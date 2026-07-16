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
 * @typedef {{sessionId:string, provider:string, toolCalls?:number,
 *            filesEdited?:string[], firstPrompt?:(string|null),
 *            firstPromptTs?:(string|null)}} SessionFacts
 */

/**
 * Apply per-session facts a provider extracted alongside its usage events
 * (see INTERFACE.md): tool-call counts, edited-file paths, and the first user
 * prompt. Fills the sessions columns the event rollup pass leaves untouched.
 *
 *  - tool_calls: incremented by the batch's delta (each transcript line is read
 *    exactly once thanks to the byte cursors, so deltas never double-count).
 *  - files_edited: paths go into session_files (INSERT OR IGNORE), and the
 *    column is refreshed to the distinct count — idempotent across batches.
 *  - first_prompt: set only when currently NULL (the first prompt never changes;
 *    for sessions whose opening lines were ingested before this feature existed
 *    it simply stays NULL and the advisor tolerates that).
 *
 * The sessions row may not exist yet (a user prompt usually precedes the first
 * assistant event), so a minimal stub is inserted first; the rollup pass later
 * fills the aggregate columns via its own UPSERT.
 * @param {DatabaseSync} db
 * @param {Array<SessionFacts>} facts
 * @returns {number} Number of sessions updated.
 */
export function applySessionFacts(db, facts) {
  if (!Array.isArray(facts) || facts.length === 0) return 0;

  const stub = db.prepare(
    `INSERT INTO sessions (session_id, provider, project, started_at)
       VALUES (?, ?, '', ?)
       ON CONFLICT(session_id) DO NOTHING`
  );
  const addToolCalls = db.prepare(
    `UPDATE sessions SET tool_calls = tool_calls + ? WHERE session_id = ?`
  );
  const addFile = db.prepare(
    `INSERT OR IGNORE INTO session_files (session_id, file) VALUES (?, ?)`
  );
  const refreshFileCount = db.prepare(
    `UPDATE sessions SET files_edited =
       (SELECT COUNT(*) FROM session_files WHERE session_id = ?)
     WHERE session_id = ?`
  );
  const setFirstPrompt = db.prepare(
    `UPDATE sessions SET first_prompt = ? WHERE session_id = ? AND first_prompt IS NULL`
  );

  let updated = 0;
  db.exec('BEGIN');
  try {
    for (const f of facts) {
      if (!f || !f.sessionId) continue;
      stub.run(f.sessionId, f.provider || '', f.firstPromptTs == null ? null : f.firstPromptTs);
      if (Number(f.toolCalls) > 0) addToolCalls.run(Number(f.toolCalls), f.sessionId);
      if (Array.isArray(f.filesEdited) && f.filesEdited.length) {
        for (const file of f.filesEdited) {
          if (file) addFile.run(f.sessionId, String(file));
        }
        refreshFileCount.run(f.sessionId, f.sessionId);
      }
      if (typeof f.firstPrompt === 'string' && f.firstPrompt.trim()) {
        setFirstPrompt.run(f.firstPrompt.trim(), f.sessionId);
      }
      updated++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return updated;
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
