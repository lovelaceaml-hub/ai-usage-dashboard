-- AI Usage Dashboard schema. db.js applies this on startup (idempotent).
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS usage_events (
  request_id      TEXT PRIMARY KEY,
  provider        TEXT NOT NULL,
  session_id      TEXT NOT NULL,
  project         TEXT NOT NULL,
  model           TEXT NOT NULL,
  ts              TEXT NOT NULL,            -- ISO 8601 UTC
  input           INTEGER NOT NULL DEFAULT 0,
  output          INTEGER NOT NULL DEFAULT 0,
  cache_creation  INTEGER NOT NULL DEFAULT 0,
  cache_read      INTEGER NOT NULL DEFAULT 0,
  cache_1h        INTEGER NOT NULL DEFAULT 0,
  cache_5m        INTEGER NOT NULL DEFAULT 0,
  web_search      INTEGER NOT NULL DEFAULT 0,
  web_fetch       INTEGER NOT NULL DEFAULT 0,
  reasoning_output INTEGER NOT NULL DEFAULT 0,
  is_subagent     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON usage_events (ts);
CREATE INDEX IF NOT EXISTS idx_events_provider_ts ON usage_events (provider, ts);
CREATE INDEX IF NOT EXISTS idx_events_session ON usage_events (session_id);
CREATE INDEX IF NOT EXISTS idx_events_provider_model ON usage_events (provider, model);
-- Results tab chats (collector/results/compute.js computeChats): rows in the
-- exact GROUP BY order (provider, session, model, subagent flag, UTC hour) and
-- carrying every column the query reads, so a 90-day request streams this
-- index instead of sorting about 400k table rows. Queried with INDEXED BY.
CREATE INDEX IF NOT EXISTS idx_events_results ON usage_events
  (provider, session_id, model, is_subagent, substr(ts, 1, 13), ts, input, output, cache_creation);

-- One row per completed provider turn/message. Token usage stays in
-- usage_events because Codex streams it in multiple deltas; this table keeps
-- the effort and timing facts that belong to the completed turn as a whole.
CREATE TABLE IF NOT EXISTS turn_metrics (
  provider                   TEXT NOT NULL,
  turn_id                    TEXT NOT NULL,
  session_id                 TEXT NOT NULL,
  project                    TEXT NOT NULL,
  model                      TEXT NOT NULL,
  effort                     TEXT,
  speed_mode                 TEXT,
  started_at                 TEXT,
  completed_at               TEXT,
  duration_ms                INTEGER,
  time_to_first_token_ms     INTEGER,
  output_tokens              INTEGER NOT NULL DEFAULT 0,
  output_tokens_per_sec      REAL,
  source                     TEXT NOT NULL,
  updated_at                 TEXT NOT NULL,
  PRIMARY KEY (provider, turn_id)
);
CREATE INDEX IF NOT EXISTS idx_turn_metrics_completed ON turn_metrics (completed_at);
CREATE INDEX IF NOT EXISTS idx_turn_metrics_provider_model ON turn_metrics (provider, model);
CREATE INDEX IF NOT EXISTS idx_turn_metrics_provider_completed
  ON turn_metrics (provider, completed_at DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS limit_snapshots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  provider     TEXT NOT NULL,
  window_key   TEXT NOT NULL,
  utilization  REAL NOT NULL,
  resets_at    TEXT,
  captured_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_lookup ON limit_snapshots (provider, window_key, captured_at);

CREATE TABLE IF NOT EXISTS sessions (
  session_id     TEXT PRIMARY KEY,
  provider       TEXT NOT NULL,
  project        TEXT NOT NULL,
  started_at     TEXT,
  ended_at       TEXT,
  turns          INTEGER NOT NULL DEFAULT 0,
  models_json    TEXT NOT NULL DEFAULT '{}',  -- {model: outputTokens}
  input          INTEGER NOT NULL DEFAULT 0,
  output         INTEGER NOT NULL DEFAULT 0,
  cache_read     INTEGER NOT NULL DEFAULT 0,
  cache_creation INTEGER NOT NULL DEFAULT 0,
  tool_calls     INTEGER NOT NULL DEFAULT 0,
  subagent_count INTEGER NOT NULL DEFAULT 0,
  files_edited   INTEGER NOT NULL DEFAULT 0,
  first_prompt   TEXT
);

CREATE TABLE IF NOT EXISTS daily_rollups (
  day            TEXT NOT NULL,               -- YYYY-MM-DD (local time)
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  project        TEXT NOT NULL,
  input          INTEGER NOT NULL DEFAULT 0,
  output         INTEGER NOT NULL DEFAULT 0,
  cache_read     INTEGER NOT NULL DEFAULT 0,
  cache_creation INTEGER NOT NULL DEFAULT 0,
  weighted       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider, model, project)
);

-- Powers the peak-hours (time-of-day) analysis. One tiny row per local
-- calendar day + local hour + provider, kept forever. `tokens` is the raw
-- total (input + output + cache_creation + cache_read, the four raw columns
-- daily_rollups stores); `weighted` uses the SAME model-weighted formula as
-- daily_rollups ((input + output*4 + cache_creation) * modelWeight, summed
-- across the hour's models). Hours are bucketed in the Mac's LOCAL timezone
-- (the conversion is done in JS, not SQL — see rollups.js).
CREATE TABLE IF NOT EXISTS hourly_rollups (
  day       TEXT NOT NULL,               -- YYYY-MM-DD (local time)
  hour      INTEGER NOT NULL,            -- 0-23 (local time)
  provider  TEXT NOT NULL,
  tokens    INTEGER NOT NULL DEFAULT 0,
  weighted  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, hour, provider)
);

-- Session enrichment side tables (Phase 4). Populated by the session-meta pathway
-- (see collector/providers/INTERFACE.md). They let files_edited and subagent_count be
-- maintained as DISTINCT counts incrementally: providers emit the file paths / subagent
-- transcript ids they see in newly-read transcript lines, INSERT OR IGNORE dedupes them,
-- and sessions.files_edited / sessions.subagent_count are recomputed as COUNT(*). Tiny
-- (a few rows per session); safe to wipe + rebuild during the one-time re-enrichment pass.
CREATE TABLE IF NOT EXISTS session_files (
  session_id TEXT NOT NULL,
  file_path  TEXT NOT NULL,
  PRIMARY KEY (session_id, file_path)
);
CREATE TABLE IF NOT EXISTS session_subagents (
  session_id TEXT NOT NULL,
  agent_id   TEXT NOT NULL,           -- distinct subagent transcript / spawned-agent id
  PRIMARY KEY (session_id, agent_id)
);

CREATE TABLE IF NOT EXISTS advisor_sessions (
  session_id          TEXT PRIMARY KEY,
  actual_model        TEXT NOT NULL,
  adequate_tier       TEXT NOT NULL,           -- T1 | T2 | T3
  recommended_model   TEXT NOT NULL,
  confidence          TEXT NOT NULL,           -- high | medium | low
  weighted_used       INTEGER NOT NULL,
  weighted_if_adequate INTEGER NOT NULL,
  reasons_json        TEXT NOT NULL,           -- ["plain-English reason", ...]
  classified_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS advisor_weekly (
  week_start  TEXT PRIMARY KEY,               -- YYYY-MM-DD (Sunday)
  report_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notify_state (
  key             TEXT PRIMARY KEY,           -- "claude:seven_day:80"
  fired_at        TEXT NOT NULL,
  armed_resets_at TEXT                        -- re-fire allowed when resets_at changes
);

-- Tracks a provider's currently-maxed-out window so we can fire a "limit has
-- reset" notification the moment it frees up. One row per provider (a
-- provider only ever arms on its single latest-resetting maxed window).
CREATE TABLE IF NOT EXISTS reset_arm (
  provider        TEXT PRIMARY KEY,
  window_key      TEXT NOT NULL,
  armed_resets_at TEXT                        -- the binding window's resetsAt when armed
);

-- "every reset" mode (notifications.resetPingMode = "every"): remembers the
-- reset boundary last seen for EVERY tracked window, so a rollover can be
-- detected per window rather than one-per-provider. Deliberately a separate
-- table from reset_arm: that one is keyed by provider alone and is still used
-- by the older maxed-only mode.
-- Surprise-refill detection: remembers the last utilization seen per window so
-- a quota top-up that leaves resets_at untouched can still be noticed. The
-- rollover check (reset_arm_window, below) is blind to these — it compares
-- reset boundaries and never reads utilization at all.
--
-- armed_resets_at is stored alongside so a drop can be attributed correctly:
-- if the boundary also moved, it was an ordinary rollover and the rollover
-- check already pinged, so this one stays quiet.
CREATE TABLE IF NOT EXISTS refill_arm (
  provider         TEXT NOT NULL,
  window_key       TEXT NOT NULL,
  last_utilization REAL,
  armed_resets_at  TEXT,
  PRIMARY KEY (provider, window_key)
);

CREATE TABLE IF NOT EXISTS reset_arm_window (
  provider        TEXT NOT NULL,
  window_key      TEXT NOT NULL,
  armed_resets_at TEXT NOT NULL,              -- the boundary in effect when last seen
  PRIMARY KEY (provider, window_key)
);

CREATE TABLE IF NOT EXISTS file_cursors (
  path       TEXT PRIMARY KEY,
  inode      INTEGER,
  bytes_read INTEGER NOT NULL DEFAULT 0,
  mtime      TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Antigravity weekly quota attribution.
--
-- Antigravity reports no tokens at all, so a per-model breakdown cannot be measured
-- the way Claude's and Codex's are. What it does report is how much of each pool's
-- weekly limit is left, and which model the IDE currently has selected. Every poll
-- compares the pool's remaining fraction with the previous reading and credits the
-- drop to the selected model, provided that model actually draws on the pool that
-- moved; otherwise the drop is recorded as unattributed rather than guessed at.
--
-- consumed is a fraction of the whole weekly limit (0..1), not tokens, and the rows
-- are scoped to one weekly window by its reset timestamp so a new week starts clean.
CREATE TABLE IF NOT EXISTS antigravity_quota_attribution (
  week_reset TEXT NOT NULL,                   -- the weekly window's resetsAt
  pool       TEXT NOT NULL,                   -- 'gemini' | 'claude_gpt'
  model      TEXT NOT NULL,                   -- model label, or '' when unattributed
  consumed   REAL NOT NULL DEFAULT 0,         -- summed fraction of the weekly limit
  updated_at TEXT,
  PRIMARY KEY (week_reset, pool, model)
);

-- Last weekly reading per pool, so the next poll can measure the movement.
CREATE TABLE IF NOT EXISTS antigravity_quota_cursor (
  pool        TEXT PRIMARY KEY,
  week_reset  TEXT NOT NULL,
  remaining   REAL NOT NULL,
  observed_at TEXT
);
