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
import { readFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX_MODEL_CATALOG, formatModelName } from './model-catalog.js';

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
 * Automatically recovers from malformed/corrupted DB files by archiving them.
 * @param {string} dbPath Absolute or relative path to the .db file.
 * @returns {DatabaseSync}
 */
export function openDb(dbPath) {
  const dir = dirname(resolve(dbPath));
  mkdirSync(dir, { recursive: true });

  let db;
  try {
    db = new DatabaseSync(dbPath);
    const schema = readFileSync(resolve(__dirname, 'schema.sql'), 'utf8');
    db.exec(schema);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 10000;');
    return db;
  } catch (err) {
    const isMalformed = err && typeof err.message === 'string' && (err.message.includes('malformed') || err.message.includes('corrupt'));
    if (isMalformed) {
      const corruptPath = `${dbPath}.corrupt-${Date.now()}`;
      console.error(`[warn] Database at ${dbPath} was malformed (${err.message}). Moving to ${corruptPath} and initializing a fresh database.`);
      try {
        if (db) {
          try { db.close(); } catch (_) {}
        }
        if (existsSync(dbPath)) {
          renameSync(dbPath, corruptPath);
        }
        for (const ext of ['-wal', '-shm']) {
          if (existsSync(dbPath + ext)) {
            try {
              renameSync(dbPath + ext, corruptPath + ext);
            } catch (sidecarErr) {
              console.error(`[warn] Could not move ${dbPath}${ext} aside: ${sidecarErr.message}`);
            }
          }
        }
      } catch (moveErr) {
        console.error(`[error] Failed to archive malformed database: ${moveErr.message}`);
        throw err;
      }
      const freshDb = new DatabaseSync(dbPath);
      const schema = readFileSync(resolve(__dirname, 'schema.sql'), 'utf8');
      freshDb.exec(schema);
      freshDb.exec('PRAGMA journal_mode = WAL;');
      freshDb.exec('PRAGMA foreign_keys = ON;');
      freshDb.exec('PRAGMA busy_timeout = 10000;');
      return freshDb;
    } else {
      throw err;
    }
  }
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
 * Insert or update completed-turn performance records. A provider may first
 * report a partial record and later fill in timing fields, so null incoming
 * values never erase a value already stored for the same turn.
 * @param {DatabaseSync} db
 * @param {Array<Record<string, any>>} metrics
 * @returns {number}
 */
export function upsertTurnMetrics(db, metrics) {
  if (!Array.isArray(metrics) || metrics.length === 0) return 0;

  const stmt = db.prepare(`
    INSERT INTO turn_metrics
      (provider, turn_id, session_id, project, model, effort, speed_mode,
       started_at, completed_at, duration_ms, time_to_first_token_ms,
       output_tokens, output_tokens_per_sec, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, turn_id) DO UPDATE SET
      session_id = excluded.session_id,
      project = excluded.project,
      model = excluded.model,
      effort = COALESCE(excluded.effort, turn_metrics.effort),
      speed_mode = COALESCE(excluded.speed_mode, turn_metrics.speed_mode),
      started_at = COALESCE(excluded.started_at, turn_metrics.started_at),
      completed_at = COALESCE(excluded.completed_at, turn_metrics.completed_at),
      duration_ms = COALESCE(excluded.duration_ms, turn_metrics.duration_ms),
      time_to_first_token_ms = COALESCE(excluded.time_to_first_token_ms, turn_metrics.time_to_first_token_ms),
      output_tokens = MAX(turn_metrics.output_tokens, excluded.output_tokens),
      output_tokens_per_sec = COALESCE(excluded.output_tokens_per_sec, turn_metrics.output_tokens_per_sec),
      source = excluded.source,
      updated_at = excluded.updated_at
  `);

  let count = 0;
  db.exec('BEGIN');
  try {
    for (const metric of metrics) {
      if (!metric || !metric.provider || !metric.turnId) continue;
      const now = new Date().toISOString();
      stmt.run(
        String(metric.provider),
        String(metric.turnId),
        String(metric.sessionId || ''),
        String(metric.project || ''),
        String(metric.model || 'unknown'),
        metric.effort == null ? null : String(metric.effort),
        metric.speedMode == null ? null : String(metric.speedMode),
        metric.startedAt == null ? null : String(metric.startedAt),
        metric.completedAt == null ? null : String(metric.completedAt),
        integerOrNull(metric.durationMs),
        integerOrNull(metric.timeToFirstTokenMs),
        Math.max(0, Number(metric.outputTokens) || 0),
        numberOrNull(metric.outputTokensPerSec),
        String(metric.source || 'transcript'),
        now
      );
      count++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return count;
}

function integerOrNull(value) {
  if (value == null || value === '') return null;
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value)) : null;
}

function numberOrNull(value) {
  if (value == null || value === '') return null;
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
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
  const current = db
    .prepare(
      `SELECT utilization FROM limit_snapshots
         WHERE provider = ? AND window_key = ?
         ORDER BY captured_at DESC, id DESC
         LIMIT 1`
    )
    .get(provider, windowKey);
  if (!current) return null;

  // Find the newest older value that differs from the current one without
  // materializing the entire snapshot history into JavaScript.
  const changed = db
    .prepare(
      `SELECT captured_at FROM limit_snapshots
         WHERE provider = ? AND window_key = ? AND utilization != ?
         ORDER BY captured_at DESC, id DESC
         LIMIT 1`
    )
    .get(provider, windowKey, current.utilization);
  if (changed) return changed.captured_at;

  // Every row has the same utilization — frozen since the earliest sighting we have.
  const earliest = db
    .prepare(
      `SELECT captured_at FROM limit_snapshots
         WHERE provider = ? AND window_key = ?
         ORDER BY captured_at ASC, id ASC
         LIMIT 1`
    )
    .get(provider, windowKey);
  return earliest ? earliest.captured_at : null;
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
 * True when at least one local usage event exists at or after `sinceIso`.
 * Freeze detection only needs existence, so this avoids counting and scanning
 * every matching event on each status refresh.
 * @param {DatabaseSync} db
 * @param {string} provider
 * @param {string} sinceIso
 * @returns {boolean}
 */
export function hasEventSince(db, provider, sinceIso) {
  const row = db
    .prepare(
      `SELECT ts FROM usage_events
         WHERE provider = ?
         ORDER BY ts DESC
         LIMIT 1`
    )
    .get(provider);
  return Boolean(row && row.ts && String(row.ts) >= String(sinceIso));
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
  let rows;
  if (provider) {
    rows = db
      .prepare(
        `SELECT * FROM limit_snapshots WHERE captured_at >= ? AND provider = ?
           ORDER BY captured_at ASC, id ASC`
      )
      .all(cutoff, provider);
  } else {
    rows = db
      .prepare(
        `SELECT * FROM limit_snapshots WHERE captured_at >= ?
           ORDER BY captured_at ASC, id ASC`
      )
      .all(cutoff);
  }

  // Two older collector revisions created rows that were never supplied by a provider:
  // Antigravity weekly pools were inferred from its 5-hour quota, and Claude's Fable row
  // was copied from the account-wide weekly window at 0%. Preserve the raw database for
  // audit/recovery, but never graph or export those fabricated observations. A genuine
  // Claude Fable series starts at its first non-zero provider-supplied observation; later
  // zeroes remain valid and are retained. One integration poll also briefly collapsed
  // Antigravity's two families into a generic bucket; only that exact observation is hidden.
  // Find the trust boundary across all history, not only the requested chart range.
  // Otherwise a legitimate 0% after reset would disappear once the first real non-zero
  // observation ages outside a 7/14/30-day query.
  const firstRealFableAt = new Map(db.prepare(
    `SELECT window_key, MIN(captured_at) AS captured_at FROM limit_snapshots
       WHERE provider = 'claude'
         AND window_key IN ('seven_day_fable', 'seven_day_fable_5')
         AND utilization > 0
       GROUP BY window_key`
  ).all().map((row) => [row.window_key, row.captured_at]));

  return rows.filter((row) => {
    const wasTransientMixedAntigravityBucket =
      row.provider === 'antigravity' &&
      row.window_key === 'bucket_1' &&
      Number(row.utilization) === 0 &&
      row.captured_at === '2026-08-21T17:43:49.962Z';
    if (
      row.provider === 'antigravity' &&
      (
        row.window_key === 'gemini_weekly_bucket' ||
        row.window_key === 'claude_gpt_weekly_bucket' ||
        wasTransientMixedAntigravityBucket
      )
    ) {
      return false;
    }
    if (
      row.provider === 'claude' &&
      (row.window_key === 'seven_day_fable' || row.window_key === 'seven_day_fable_5')
    ) {
      const trustedAt = firstRealFableAt.get(row.window_key);
      return trustedAt != null && row.captured_at >= trustedAt;
    }
    return true;
  });
}

/**
 * Return the newest completed/observed turn metric for one provider.
 * @param {DatabaseSync} db
 * @param {string} provider
 * @returns {Record<string, any>|null}
 */
export function latestTurnMetric(db, provider) {
  const row = db.prepare(`
    SELECT provider, turn_id, session_id, project, model, effort, speed_mode,
           started_at, completed_at, duration_ms, time_to_first_token_ms,
           output_tokens, output_tokens_per_sec, source
      FROM turn_metrics INDEXED BY idx_turn_metrics_provider_completed
     WHERE provider = ?
     ORDER BY completed_at DESC, started_at DESC, updated_at DESC
     LIMIT 1
  `).get(provider);
  return row || null;
}

/**
 * Aggregate turn metrics by provider/model for the dashboard. Codex rows are
 * seeded from the fixed catalog so unused models remain visible with zeroes.
 * @param {DatabaseSync} db
 * @param {{days?:number, provider?:string}} opts
 * @returns {{days:number, generatedAt:string, providers:Record<string, any>}}
 */
export function performanceSummary(db, { days = 30, provider } = {}) {
  const n = Math.max(1, Number(days) || 30);
  const cutoff = new Date(Date.now() - n * 86400000).toISOString();
  const params = provider ? [cutoff, cutoff, provider] : [cutoff, cutoff];
  const whereProvider = provider ? ' AND provider = ?' : '';
  const metricsSource = provider
    ? 'FROM turn_metrics INDEXED BY idx_turn_metrics_provider_completed'
    : 'FROM turn_metrics INDEXED BY idx_turn_metrics_completed';
  const rows = db.prepare(`
    SELECT provider, model, effort, speed_mode,
           COUNT(*) AS turns,
           SUM(output_tokens) AS output_tokens,
           SUM(CASE WHEN duration_ms IS NULL THEN 0 ELSE duration_ms END) AS duration_total,
           SUM(CASE WHEN duration_ms IS NULL THEN 0 ELSE 1 END) AS duration_count,
           SUM(CASE WHEN time_to_first_token_ms IS NULL THEN 0 ELSE time_to_first_token_ms END) AS ttft_total,
           SUM(CASE WHEN time_to_first_token_ms IS NULL THEN 0 ELSE 1 END) AS ttft_count,
           SUM(CASE WHEN output_tokens_per_sec IS NULL THEN 0 ELSE output_tokens_per_sec END) AS speed_total,
           SUM(CASE WHEN output_tokens_per_sec IS NULL THEN 0 ELSE 1 END) AS speed_count,
           MAX(COALESCE(completed_at, started_at)) AS latest_observed_at
      ${metricsSource}
     WHERE (completed_at >= ? OR (completed_at IS NULL AND started_at >= ?))${whereProvider}
     GROUP BY provider, model, effort, speed_mode
  `).all(...params);

  /** @type {Record<string, Map<string, any>>} */
  const grouped = {};

  for (const row of rows) {
    const name = String(row.provider || 'unknown');
    const model = String(row.model || 'unknown');
    const byModel = grouped[name] || (grouped[name] = new Map());
    let aggregate = byModel.get(model);
    if (!aggregate) {
      aggregate = {
        model,
        label: formatModelName(model),
        turns: 0,
        outputTokens: 0,
        durationTotal: 0,
        durationCount: 0,
        ttftTotal: 0,
        ttftCount: 0,
        speedTotal: 0,
        speedCount: 0,
        effortCounts: {},
        speedModes: {},
        latestCompletedAt: null,
      };
      byModel.set(model, aggregate);
    }
    const turns = Number(row.turns) || 0;
    aggregate.turns += turns;
    aggregate.outputTokens += Number(row.output_tokens) || 0;
    aggregate.durationTotal += Number(row.duration_total) || 0;
    aggregate.durationCount += Number(row.duration_count) || 0;
    aggregate.ttftTotal += Number(row.ttft_total) || 0;
    aggregate.ttftCount += Number(row.ttft_count) || 0;
    aggregate.speedTotal += Number(row.speed_total) || 0;
    aggregate.speedCount += Number(row.speed_count) || 0;
    if (row.effort) aggregate.effortCounts[row.effort] = (aggregate.effortCounts[row.effort] || 0) + turns;
    if (row.speed_mode) aggregate.speedModes[row.speed_mode] = (aggregate.speedModes[row.speed_mode] || 0) + turns;
    if (!aggregate.latestCompletedAt || row.latest_observed_at > aggregate.latestCompletedAt) {
      aggregate.latestCompletedAt = row.latest_observed_at || null;
    }
  }

  /** @type {string[]} */
  const providerNames = provider
    ? [provider]
    : Object.keys(grouped);
  if (!provider && grouped.codex == null) providerNames.push('codex');

  /** @type {Record<string, any>} */
  const providers = {};
  for (const name of providerNames) {
    const byModel = grouped[name] || new Map();
    if (name === 'codex') {
      for (const entry of CODEX_MODEL_CATALOG) {
        if (!byModel.has(entry.id)) {
          byModel.set(entry.id, {
            model: entry.id,
            label: entry.label,
            turns: 0,
            outputTokens: 0,
            durationTotal: 0,
            durationCount: 0,
            ttftTotal: 0,
            ttftCount: 0,
            speedTotal: 0,
            speedCount: 0,
            effortCounts: {},
            speedModes: {},
            latestCompletedAt: null,
          });
        }
      }
    }

    const orderedAggregates = name === 'codex'
      ? [
          ...CODEX_MODEL_CATALOG.map((entry) => byModel.get(entry.id)),
          ...[...byModel.values()]
            .filter((aggregate) => !CODEX_MODEL_CATALOG.some((entry) => entry.id === aggregate.model))
            .sort((a, b) => b.outputTokens - a.outputTokens || a.label.localeCompare(b.label)),
        ]
      : [...byModel.values()];
    const models = orderedAggregates.map((aggregate) => ({
      model: aggregate.model,
      label: aggregate.label,
      turns: aggregate.turns,
      outputTokens: aggregate.outputTokens,
      avgDurationMs: aggregate.durationCount ? aggregate.durationTotal / aggregate.durationCount : null,
      avgTimeToFirstTokenMs: aggregate.ttftCount ? aggregate.ttftTotal / aggregate.ttftCount : null,
      avgOutputTokensPerSec: aggregate.speedCount ? aggregate.speedTotal / aggregate.speedCount : null,
      effortCounts: aggregate.effortCounts,
      speedModes: aggregate.speedModes,
      latestCompletedAt: aggregate.latestCompletedAt,
    }));
    providers[name] = {
      models,
      latest: publicTurnMetric(latestTurnMetricSince(db, name, cutoff)),
    };
  }

  return { days: n, generatedAt: new Date().toISOString(), providers };
}

/** @param {DatabaseSync} db @param {string} provider @param {string} cutoff */
function latestTurnMetricSince(db, provider, cutoff) {
  const row = db.prepare(`
    SELECT provider, turn_id, session_id, project, model, effort, speed_mode,
           started_at, completed_at, duration_ms, time_to_first_token_ms,
           output_tokens, output_tokens_per_sec, source
      FROM turn_metrics INDEXED BY idx_turn_metrics_provider_completed
     WHERE provider = ?
       AND (completed_at >= ? OR (completed_at IS NULL AND started_at >= ?))
     ORDER BY completed_at DESC, started_at DESC, updated_at DESC
     LIMIT 1
  `).get(provider, cutoff, cutoff);
  return row || null;
}

/** @param {Record<string, any>|null} row */
function publicTurnMetric(row) {
  if (!row) return null;
  return {
    model: row.model || 'unknown',
    label: formatModelName(row.model),
    effort: row.effort || null,
    speedMode: row.speed_mode || null,
    outputTokensPerSec: row.output_tokens_per_sec == null ? null : Number(row.output_tokens_per_sec),
    timeToFirstTokenMs: row.time_to_first_token_ms == null ? null : Number(row.time_to_first_token_ms),
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
    outputTokens: Number(row.output_tokens) || 0,
    completedAt: row.completed_at || row.started_at || null,
  };
}

/**
 * Records one Antigravity weekly-quota reading and credits any movement since the last
 * reading to the model that was selected at the time.
 *
 * Antigravity publishes no token counts, so this sampled attribution is the only per-model
 * measurement available for it. Two rules keep it honest rather than merely plausible:
 * a drop is credited to `selectedModel` ONLY when that model draws on the pool that
 * actually moved, and a new weekly window (a changed `weekReset`) starts from a fresh
 * baseline instead of counting the refill as usage. Everything it cannot place lands
 * under the unattributed row (`model = ''`) so the total always adds up.
 *
 * @param {DatabaseSync} db
 * @param {{pool: string, weekReset: string, remaining: number, selectedModel: string|null,
 *          selectedModelPool: string|null, observedAt: string}} sample
 * @returns {{credited: number, model: string}|null} the movement recorded, or null for none
 */
export function recordAntigravityQuotaSample(db, sample) {
  const { pool, weekReset, remaining, selectedModel, selectedModelPool, observedAt } = sample;
  if (!pool || !weekReset || !Number.isFinite(remaining)) return null;

  const prev = db
    .prepare('SELECT week_reset, remaining FROM antigravity_quota_cursor WHERE pool = ?')
    .get(pool);

  const setCursor = () =>
    db
      .prepare(
        `INSERT INTO antigravity_quota_cursor (pool, week_reset, remaining, observed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(pool) DO UPDATE SET
           week_reset = excluded.week_reset,
           remaining = excluded.remaining,
           observed_at = excluded.observed_at`
      )
      .run(pool, weekReset, remaining, observedAt);

  // First sighting, or the week rolled over: re-baseline, credit nothing.
  if (!prev || prev.week_reset !== weekReset) {
    setCursor();
    return null;
  }

  // Below this the movement is smaller than the reading's own resolution; treating it as
  // usage would turn provider rounding into invented consumption.
  const MIN_MOVEMENT = 0.0005;
  const consumed = (Number(prev.remaining) || 0) - remaining;
  setCursor();
  if (!(consumed >= MIN_MOVEMENT)) return null; // unchanged, or refilled

  const model = selectedModel && selectedModelPool === pool ? selectedModel : '';
  db.prepare(
    `INSERT INTO antigravity_quota_attribution (week_reset, pool, model, consumed, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(week_reset, pool, model) DO UPDATE SET
       consumed = consumed + excluded.consumed,
       updated_at = excluded.updated_at`
  ).run(weekReset, pool, model, consumed, observedAt);

  return { credited: consumed, model };
}

/**
 * Per-model share of Antigravity's weekly limits for the given weekly windows, as a
 * percentage of each pool's whole weekly allowance. Rows from other weeks are ignored, so
 * a finished week never leaks into the current one.
 *
 * @param {DatabaseSync} db
 * @param {string[]} weekResets  the resetsAt values of the weekly windows now in effect
 * @returns {Array<{model:string, pool:string, percent:number}>} sorted percent descending
 */
export function antigravityWeeklyByModel(db, weekResets) {
  const resets = (weekResets || []).filter(Boolean);
  if (resets.length === 0) return [];

  const placeholders = resets.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT model, pool, SUM(consumed) consumed
         FROM antigravity_quota_attribution
        WHERE week_reset IN (${placeholders})
        GROUP BY model, pool`
    )
    .all(...resets);

  return rows
    .map((r) => ({
      model: String(r.model || ''),
      pool: String(r.pool || ''),
      percent: (Number(r.consumed) || 0) * 100,
    }))
    .filter((r) => r.percent > 0)
    .sort((a, b) => b.percent - a.percent || a.model.localeCompare(b.model));
}
