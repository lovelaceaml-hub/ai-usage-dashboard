// @ts-check
/**
 * Storage layer for the AI Usage Dashboard.
 *
 * Wraps node:sqlite `DatabaseSync`. All functions are synchronous (SQLite is
 * synchronous) and defensive: this module runs inside a long-lived daemon, so a
 * single bad batch must never crash the process. No console output — pure library.
 *
 * Field mapping note: providers emit already-normalised `UsageEvent` objects in
 * camelCase (see collector/providers/INTERFACE.md). This module maps those to the
 * snake_case columns of `usage_events` and does nothing else to them.
 */

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Ordered mapping of usage_events columns -> UsageEvent field -> default value.
 * The order defines the prepared-statement column/placeholder order.
 * @type {ReadonlyArray<[string, string, string|number]>}
 */
const EVENT_COLUMNS = [
  ['request_id', 'requestId', ''],
  ['provider', 'provider', ''],
  ['session_id', 'sessionId', ''],
  ['project', 'project', ''],
  ['model', 'model', ''],
  ['ts', 'ts', ''],
  ['input', 'input', 0],
  ['output', 'output', 0],
  ['cache_creation', 'cacheCreation', 0],
  ['cache_read', 'cacheRead', 0],
  ['cache_1h', 'cacheCreation1h', 0],
  ['cache_5m', 'cacheCreation5m', 0],
  ['web_search', 'webSearch', 0],
  ['web_fetch', 'webFetch', 0],
  ['reasoning_output', 'reasoningOutput', 0],
  ['is_subagent', 'isSubagent', 0],
];

/**
 * Open (creating if needed) the SQLite database, apply schema.sql, enable WAL.
 * @param {string} dbPath Absolute or relative path to the .db file.
 * @returns {DatabaseSync}
 */
export function openDb(dbPath) {
  const dir = dirname(resolve(dbPath));
  mkdirSync(dir, { recursive: true });

  const db = new DatabaseSync(dbPath);
  const schema = readFileSync(resolve(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
  // schema.sql already declares WAL, but set it explicitly so a pre-existing DB
  // opened without the pragma is upgraded too.
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

/**
 * Insert or replace a batch of usage events, keyed on request_id.
 * Streaming rewrites the same requestId with growing numbers — the last write wins.
 * Runs in a single transaction with one prepared statement.
 * @param {DatabaseSync} db
 * @param {Array<Record<string, any>>} events UsageEvent objects (camelCase).
 * @returns {number} Number of rows written.
 */
export function upsertEvents(db, events) {
  if (!Array.isArray(events) || events.length === 0) return 0;

  const cols = EVENT_COLUMNS.map(([c]) => c).join(', ');
  const placeholders = EVENT_COLUMNS.map(() => '?').join(', ');
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO usage_events (${cols}) VALUES (${placeholders})`
  );

  let count = 0;
  db.exec('BEGIN');
  try {
    for (const ev of events) {
      if (!ev || ev.requestId == null) continue; // request_id is the primary key
      const params = EVENT_COLUMNS.map(([, key, dflt]) => {
        const v = ev[key];
        if (v == null) return dflt;
        // is_subagent stored as 0/1 integer
        if (key === 'isSubagent') return v ? 1 : 0;
        return v;
      });
      stmt.run(...params);
      count++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return count;
}

/**
 * Record one limit_snapshots row per window, skipping a window when the latest
 * existing snapshot for (provider, window_key) has identical utilization AND
 * resets_at (avoids unbounded duplicate rows from frequent polling).
 * @param {DatabaseSync} db
 * @param {string} provider
 * @param {Array<{key:string, utilization:number, resetsAt:(string|null)}>} windows
 * @param {string} capturedAt ISO 8601 timestamp of this poll.
 * @returns {number} Number of snapshot rows inserted.
 */
export function recordSnapshots(db, provider, windows, capturedAt) {
  if (!Array.isArray(windows) || windows.length === 0) return 0;

  const latest = db.prepare(
    `SELECT utilization, resets_at FROM limit_snapshots
       WHERE provider = ? AND window_key = ?
       ORDER BY captured_at DESC, id DESC LIMIT 1`
  );
  const insert = db.prepare(
    `INSERT INTO limit_snapshots (provider, window_key, utilization, resets_at, captured_at)
       VALUES (?, ?, ?, ?, ?)`
  );

  let inserted = 0;
  db.exec('BEGIN');
  try {
    for (const w of windows) {
      if (!w || w.key == null) continue;
      const util = Number(w.utilization) || 0;
      const resetsAt = w.resetsAt == null ? null : w.resetsAt;
      const prev = latest.get(provider, w.key);
      if (
        prev &&
        prev.utilization === util &&
        (prev.resets_at == null ? null : prev.resets_at) === resetsAt
      ) {
        continue; // unchanged since last poll — skip duplicate
      }
      insert.run(provider, w.key, util, resetsAt, capturedAt);
      inserted++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return inserted;
}

/**
 * @typedef {{inode:(number|null), bytesRead:number, mtime:(string|null), lineCount:number}} FileCursor
 */

/**
 * Read the persisted cursor for a JSONL file path. lineCount lives in the meta
 * table under key `lineCount:<path>` (kept out of file_cursors to leave the schema
 * unmodified).
 * @param {DatabaseSync} db
 * @param {string} path
 * @returns {FileCursor|null}
 */
export function getCursor(db, path) {
  const row = db
    .prepare('SELECT inode, bytes_read, mtime FROM file_cursors WHERE path = ?')
    .get(path);
  if (!row) return null;
  const lc = getMeta(db, `lineCount:${path}`);
  return {
    inode: row.inode == null ? null : Number(row.inode),
    bytesRead: Number(row.bytes_read) || 0,
    mtime: row.mtime == null ? null : String(row.mtime),
    lineCount: lc == null ? 0 : Number(lc) || 0,
  };
}

/**
 * Persist a cursor for a JSONL file path.
 * @param {DatabaseSync} db
 * @param {string} path
 * @param {FileCursor} cursor
 */
export function saveCursor(db, path, cursor) {
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT OR REPLACE INTO file_cursors (path, inode, bytes_read, mtime)
         VALUES (?, ?, ?, ?)`
    ).run(
      path,
      cursor.inode == null ? null : cursor.inode,
      cursor.bytesRead || 0,
      cursor.mtime == null ? null : cursor.mtime
    );
    setMeta(db, `lineCount:${path}`, String(cursor.lineCount || 0));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Read a meta value.
 * @param {DatabaseSync} db
 * @param {string} key
 * @returns {string|null}
 */
export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? (row.value == null ? null : String(row.value)) : null;
}

/**
 * Write a meta value (upsert).
 * @param {DatabaseSync} db
 * @param {string} key
 * @param {string} value
 */
export function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    key,
    value == null ? null : String(value)
  );
}

/**
 * Apply session-feature enrichment emitted by a provider's collectEvents (see
 * collector/providers/INTERFACE.md). `sessionMeta` is keyed by sessionId:
 *   { toolCalls:number, files:string[], subagentIds:string[], firstPrompt:string|null }
 *
 * files_edited and subagent_count are maintained as DISTINCT counts via the
 * session_files / session_subagents side tables (INSERT OR IGNORE dedupes across
 * incremental reads). tool_calls is additive — each transcript line is read exactly
 * once by the cursor, and the one-time re-enrichment pass zeroes columns first, so
 * the running total never double-counts. first_prompt is written once (earliest wins).
 *
 * @param {DatabaseSync} db
 * @param {Record<string, {toolCalls?:number, files?:string[], subagentIds?:string[], firstPrompt?:(string|null)}>} sessionMeta
 * @returns {number} Number of sessions touched.
 */
export function applyEnrichment(db, sessionMeta) {
  const ids = Object.keys(sessionMeta || {});
  if (ids.length === 0) return 0;

  const insFile = db.prepare(
    'INSERT OR IGNORE INTO session_files (session_id, file_path) VALUES (?, ?)'
  );
  const insAgent = db.prepare(
    'INSERT OR IGNORE INTO session_subagents (session_id, agent_id) VALUES (?, ?)'
  );
  const addTools = db.prepare(
    'UPDATE sessions SET tool_calls = tool_calls + ? WHERE session_id = ?'
  );
  const setPrompt = db.prepare(
    `UPDATE sessions SET first_prompt = ?
       WHERE session_id = ? AND (first_prompt IS NULL OR first_prompt = '')`
  );
  const recount = db.prepare(
    `UPDATE sessions SET
        files_edited   = (SELECT COUNT(*) FROM session_files     WHERE session_id = sessions.session_id),
        subagent_count = (SELECT COUNT(*) FROM session_subagents WHERE session_id = sessions.session_id)
      WHERE session_id = ?`
  );

  let touched = 0;
  db.exec('BEGIN');
  try {
    for (const sid of ids) {
      const m = sessionMeta[sid];
      if (!m) continue;
      for (const f of m.files || []) if (f) insFile.run(sid, f);
      for (const a of m.subagentIds || []) if (a) insAgent.run(sid, a);
      if (m.toolCalls) addTools.run(Number(m.toolCalls) || 0, sid);
      if (m.firstPrompt) setPrompt.run(String(m.firstPrompt).slice(0, 500), sid);
      recount.run(sid);
      touched++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return touched;
}

/**
 * @typedef {{input:number, output:number, weighted:number}} ModelTotals
 * @typedef {{input:number, output:number, cacheRead:number, cacheCreation:number,
 *            byModel:Object<string, ModelTotals>}} DayTotals
 */

/**
 * Totals for one local day and provider, aggregated from daily_rollups.
 * @param {DatabaseSync} db
 * @param {string} provider
 * @param {string} dayLocalYYYYMMDD Local calendar day, e.g. "2026-07-15".
 * @returns {DayTotals}
 */
export function todayTotals(db, provider, dayLocalYYYYMMDD) {
  const rows = db
    .prepare(
      `SELECT model, input, output, cache_read, cache_creation, weighted
         FROM daily_rollups WHERE provider = ? AND day = ?`
    )
    .all(provider, dayLocalYYYYMMDD);

  const out = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreation: 0,
    /** @type {Object<string, ModelTotals>} */ byModel: {},
  };
  for (const r of rows) {
    out.input += Number(r.input) || 0;
    out.output += Number(r.output) || 0;
    out.cacheRead += Number(r.cache_read) || 0;
    out.cacheCreation += Number(r.cache_creation) || 0;
    const m = out.byModel[r.model] || { input: 0, output: 0, weighted: 0 };
    m.input += Number(r.input) || 0;
    m.output += Number(r.output) || 0;
    m.weighted += Number(r.weighted) || 0;
    out.byModel[r.model] = m;
  }
  return out;
}

/**
 * Local calendar day (YYYY-MM-DD) for a Date, using system-local time.
 * @param {Date} d
 * @returns {string}
 */
function localDayOf(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * daily_rollups rows for the last `days` local days (powers charts).
 * @param {DatabaseSync} db
 * @param {{days:number, provider?:string}} opts
 * @returns {Array<Record<string, any>>}
 */
export function historyDaily(db, { days, provider } = { days: 30 }) {
  const n = Math.max(1, Number(days) || 30);
  const cutoff = localDayOf(new Date(Date.now() - (n - 1) * 86400000));
  if (provider) {
    return db
      .prepare(
        `SELECT * FROM daily_rollups WHERE day >= ? AND provider = ?
           ORDER BY day ASC, provider ASC, model ASC, project ASC`
      )
      .all(cutoff, provider);
  }
  return db
    .prepare(
      `SELECT * FROM daily_rollups WHERE day >= ?
         ORDER BY day ASC, provider ASC, model ASC, project ASC`
    )
    .all(cutoff);
}

/**
 * Per-model token totals (input+output only, no cache) for one provider since
 * a given local day (inclusive) — powers the weekly per-model breakdown in
 * status.json's providers.<name>.weeklyModels. Mirrors the query style of
 * historyDaily/todayTotals above. Never throws on a missing/malformed db;
 * callers should still wrap in try/catch per the defensive style used
 * elsewhere in this file.
 * @param {DatabaseSync} db
 * @param {string} provider
 * @param {string} sinceDayYYYYMMDD Local calendar day, e.g. "2026-07-10".
 * @returns {Array<{model:string, tokens:number}>}
 */
export function weeklyModelTotals(db, provider, sinceDayYYYYMMDD) {
  const rows = db
    .prepare(
      `SELECT model, SUM(input) input, SUM(output) output
         FROM daily_rollups WHERE provider = ? AND day >= ? GROUP BY model`
    )
    .all(provider, sinceDayYYYYMMDD);
  return rows.map((r) => ({
    model: r.model,
    tokens: (Number(r.input) || 0) + (Number(r.output) || 0),
  }));
}

/**
 * hourly_rollups rows for the last `days` local days (powers the peak-hours grid).
 * Returns raw rows {day, hour, provider, tokens, weighted}; the day-of-week ×
 * hour bucketing and top-frame ranking happen in http-server.js.
 * @param {DatabaseSync} db
 * @param {{days:number, provider?:string}} opts
 * @returns {Array<Record<string, any>>}
 */
export function historyHourly(db, { days, provider } = { days: 90 }) {
  const n = Math.max(1, Number(days) || 90);
  const cutoff = localDayOf(new Date(Date.now() - (n - 1) * 86400000));
  if (provider) {
    return db
      .prepare(
        `SELECT day, hour, provider, tokens, weighted FROM hourly_rollups
           WHERE day >= ? AND provider = ?
           ORDER BY day ASC, hour ASC`
      )
      .all(cutoff, provider);
  }
  return db
    .prepare(
      `SELECT day, hour, provider, tokens, weighted FROM hourly_rollups
         WHERE day >= ?
         ORDER BY day ASC, hour ASC, provider ASC`
    )
    .all(cutoff);
}

/**
 * The captured_at of the most recent utilization CHANGE for one (provider, windowKey)
 * key in limit_snapshots. The newest row defines the CURRENT utilization; walking
 * backwards from there, the first row whose utilization differs from current marks the
 * moment the value last moved. When every stored row shares the same utilization (the
 * value has been frozen since we first ever saw it), returns the EARLIEST captured_at
 * for that key instead. Returns null when there are no rows at all for the key.
 * @param {DatabaseSync} db
 * @param {string} provider
 * @param {string} windowKey
 * @returns {string|null}
 */
export function lastUtilizationChangeAt(db, provider, windowKey) {
  const rows = db
    .prepare(
      `SELECT utilization, captured_at FROM limit_snapshots
         WHERE provider = ? AND window_key = ?
         ORDER BY captured_at DESC, id DESC`
    )
    .all(provider, windowKey);
  if (!rows.length) return null;

  const current = rows[0].utilization;
  for (const row of rows) {
    if (row.utilization !== current) return row.captured_at;
  }
  // Every row has the same utilization — frozen since the earliest sighting we have.
  return rows[rows.length - 1].captured_at;
}

/**
 * Count of usage_events rows for a provider timestamped at or after `sinceIso`. Used to
 * tell whether local usage kept happening while a provider's reported utilization sat
 * frozen (see lastUtilizationChangeAt) — a sign the provider's own number, not our
 * measurement, is stuck.
 * @param {DatabaseSync} db
 * @param {string} provider
 * @param {string} sinceIso
 * @returns {number}
 */
export function eventCountSince(db, provider, sinceIso) {
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM usage_events WHERE provider = ? AND ts >= ?`)
    .get(provider, sinceIso);
  return row ? Number(row.c) || 0 : 0;
}

/**
 * limit_snapshots rows for the last `days` days (powers charts).
 * @param {DatabaseSync} db
 * @param {{days:number, provider?:string}} opts
 * @returns {Array<Record<string, any>>}
 */
export function historySnapshots(db, { days, provider } = { days: 30 }) {
  const n = Math.max(1, Number(days) || 30);
  const cutoff = new Date(Date.now() - n * 86400000).toISOString();
  if (provider) {
    return db
      .prepare(
        `SELECT * FROM limit_snapshots WHERE captured_at >= ? AND provider = ?
           ORDER BY captured_at ASC, id ASC`
      )
      .all(cutoff, provider);
  }
  return db
    .prepare(
      `SELECT * FROM limit_snapshots WHERE captured_at >= ?
         ORDER BY captured_at ASC, id ASC`
    )
    .all(cutoff);
}
