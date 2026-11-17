// @ts-check
/**
 * Builds and atomically persists data/status.json — the single contract file
 * read by the Swift menu bar app and the web dashboard. Field names in the
 * output object are load-bearing; do not rename them without updating both
 * consumers.
 */

import path from 'node:path';
import {
  todayTotals,
  lastUtilizationChangeAt,
  hasEventSince,
  weeklyModelTotals,
  antigravityWeeklyByModel,
  latestTurnMetric,
} from './db.js';
import { CODEX_MODEL_CATALOG, formatModelName } from './model-catalog.js';
import { writeFileAtomicSync } from './fs-atomic.js';

/**
 * @typedef {Object} LimitWindow
 * @property {string} key
 * @property {string} label
 * @property {number} utilization
 * @property {string|null} resetsAt
 * @property {number} [windowMinutes]
 * @property {boolean} [limitReached]  Present (true) only when the provider itself reports
 *   the window as unavailable, independent of its reported utilization.
 * @property {boolean} [suspect]  Present (true) only when the window's utilization looks
 *   frozen while local usage kept accumulating — see detectSuspectWindows.
 */

/**
 * @typedef {Object} ProviderState
 * @property {boolean} ok
 * @property {boolean} stale
 * @property {string|null} lastSuccessAt  ISO 8601 UTC
 * @property {string|null} error
 * @property {number} parseErrors
 * @property {LimitWindow[]} windows
 * @property {string|null} [source]  Which upstream path produced this state (e.g.
 *   claude.js's "statusline_file"); gates freeze detection and the provider hint.
 * @property {{plan?:string, model?:string, contextWindow?:number, extraUsage?:object,
 *   credits?:({prompt?:{available:number,monthly:number}, flow?:{available:number,monthly:number}}|null),
 *   snapshotAt?:string}} meta
 */

// The source string antigravity.js's vscdb fallback reports (see
// collector/providers/antigravity.js collectLimits). On this source, lastSuccessAt is the
// moment we READ the cached file (so a closed IDE with a still-valid quota window isn't
// wrongly marked stale), while meta.snapshotAt is the file's own mtime — the honest
// "as of" moment for the underlying quota numbers. Used only for tooltip wording below.
const ANTIGRAVITY_VSCDB_SOURCE = 'state_vscdb';

// The source string claude.js's statusline fallback reports (see
// collector/providers/claude.js tryStatuslineFallback). Freeze detection and the
// provider hint only apply to this source — it's the one snapshot-based path known to
// go stale silently while the desktop app keeps serving a cached payload.
const CLAUDE_STATUSLINE_SOURCE = 'statusline_file';

/**
 * Flags windows whose reported utilization looks stuck: unchanged for longer than
 * `frozenAfterHours` while local usage events kept accumulating over the same span —
 * the signature of the Claude desktop app serving a cached statusline payload. Runs
 * ONLY when state.source is the Claude statusline source; other sources have no known
 * freeze failure mode. Every db call is individually try/caught so one bad query never
 * blocks status.json — a window that can't be checked is simply left off the set.
 * @param {import('node:sqlite').DatabaseSync|undefined|null} db
 * @param {string} providerName
 * @param {ProviderState} state
 * @param {object} config
 * @param {Date} now
 * @returns {Set<string>}
 */
export function detectSuspectWindows(db, providerName, state, config, now) {
  const suspect = new Set();
  if (!db || state.source !== CLAUDE_STATUSLINE_SOURCE) return suspect;

  const frozenAfterHours =
    (config.providers && config.providers[providerName] && config.providers[providerName].frozenAfterHours) ??
    6;
  const frozenAfterMs = frozenAfterHours * 3600000;

  for (const w of state.windows || []) {
    if (!w || w.key == null) continue;
    try {
      const changedAt = lastUtilizationChangeAt(db, providerName, w.key);
      if (!changedAt) continue;
      const changedMs = new Date(changedAt).getTime();
      if (!Number.isFinite(changedMs)) continue;
      if (now.getTime() - changedMs <= frozenAfterMs) continue;
      if (hasEventSince(db, providerName, changedAt)) suspect.add(w.key);
    } catch {
      // defensive: freeze detection is a nice-to-have, never block status.json
    }
  }
  return suspect;
}

/**
 * Plain-English action hint for a provider whose numbers need something the user must
 * do by hand. Today only Claude on the statusline fallback source has one — its
 * numbers stay stuck until Anthony re-runs `claude` in Terminal (this daemon is never
 * allowed to refresh the OAuth token itself).
 * @param {string} name
 * @param {ProviderState} state
 * @param {Set<string>} suspectSet
 * @returns {string|null}
 */
function providerHint(name, state, suspectSet) {
  const meta = state.meta || {};
  if (name === 'claude') {
    // Claude Code 2.1.223's native install stopped keeping its login in a Keychain entry
    // this app can read, so the official endpoint is simply out of reach. That is not an
    // expired sign-in and must not be described as one — the snapshot Claude Code itself
    // writes on every prompt is now the source, and it is live.
    if (meta.credentialsUnreadable) {
      if (state.stale || suspectSet.size) {
        // Say TERMINAL. The statusline command only runs in the terminal TUI, so the
        // desktop app updates nothing. On 2026-08-31 the old wording ("whenever a
        // session is open") read as true to Anthony while he sat in the desktop app,
        // and the numbers stayed frozen from Sat 1:44 PM until a terminal came up.
        return (
          `Claude's numbers are written by its statusline, which only runs in the ` +
          `Terminal app. The desktop app does not update them. Open Terminal, run ` +
          `claude, and leave it open for a minute to bring these numbers back.`
        );
      }
      return null;
    }
    // The sweep found the login entry but caught it mid refresh (its claudeAiOauth block
    // has no accessToken yet). That is Claude Code's own refresh in progress, not a
    // broken sign-in, and must never wear the "run claude, then /login" wording, see
    // resolveOauth() in collector/providers/claude.js.
    if (meta.loginPresentButMidRefresh) {
      return (
        `Waiting for Claude Code to finish refreshing its login. The dashboard checks ` +
        `again automatically within a few minutes, no action needed.`
      );
    }
    if (meta.authFailed || (state.source === CLAUDE_STATUSLINE_SOURCE && state.stale)) {
      // Spell out the keystrokes. There is no `claude login` subcommand — the
      // earlier wording named one, so following it literally just started a
      // session with the word "login" as the prompt and fixed nothing.
      return (
        `Claude's sign-in expired, so its usage numbers are frozen. ` +
        `Open Terminal, run claude, then type /login and finish signing in.`
      );
    }
    if (state.source === CLAUDE_STATUSLINE_SOURCE) {
      return (
        `Claude's official numbers are coming from a local snapshot${suspectSet.size ? ' and look stuck' : ''}. ` +
        `The dashboard refreshes the login automatically; if numbers look stuck for several hours, open Terminal and run claude once.`
      );
    }
  }
  return null;
}

const PROVIDER_DISPLAY_NAMES = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
};

/** @param {string} name */
function displayName(name) {
  return PROVIDER_DISPLAY_NAMES[name] || (name.charAt(0).toUpperCase() + name.slice(1));
}

/**
 * Local (Mac) calendar date as YYYY-MM-DD, derived from a Date's local getters.
 * @param {Date} d
 * @returns {string}
 */
function localDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Friendly local-time rendering for menubar tooltips: "today 10:00 PM" for
 * today, "Sat 1:00 AM" otherwise. Returns null for missing/invalid input.
 * @param {string|null|undefined} iso
 * @param {Date} now
 * @returns {string|null}
 */
function formatFriendly(iso, now) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const timeStr = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(d);
  if (sameDay) return `today ${timeStr}`;
  const weekday = new Intl.DateTimeFormat('en-US', Math.abs(d.getTime() - now.getTime()) >= 6 * 86400000 ? { month: 'short', day: 'numeric' } : { weekday: 'short' }).format(d);
  return `${weekday} ${timeStr}`;
}

/**
 * "in 2h 15m" / "in 45m" for a future ISO timestamp — the same wording the
 * dashboard's own formatCountdown produces client-side, precomputed here so
 * the Swift menu bar (which has no per-window formatter of its own for this)
 * can show it verbatim. Null when resetsAt is missing/invalid/already past —
 * never fabricate a countdown for a window that isn't live.
 * @param {string|null|undefined} iso
 * @param {Date} now
 * @returns {string|null}
 */
function formatCountdownWords(iso, now) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0) return null;
  const hours = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  if (hours >= 24) return `in ${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return `in ${hours}h ${mins}m`;
  return `in ${mins}m`;
}

/**
 * Compact countdown for the menu-bar title, where space is precious:
 * "2h15m" under 24h, else "3d". Null when not future/invalid — callers must
 * omit the whole segment rather than show a fabricated countdown.
 * @param {string|null|undefined} iso
 * @param {Date} now
 * @returns {string|null}
 */
function formatCountdownCompact(iso, now) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0) return null;
  const totalHours = Math.floor(diffMs / 3600000);
  if (totalHours >= 24) {
    const days = Math.round(totalHours / 24);
    return `${Math.max(1, days)}d`;
  }
  const mins = Math.floor((diffMs % 3600000) / 60000);
  if (totalHours > 0) return `${totalHours}h${mins}m`;
  return `${mins}m`;
}

/**
 * Earliest (soonest) future resetsAt among a set of windows — used for the
 * menu-bar title segment and tooltip countdowns, which key off "when does
 * something for this provider next reset" rather than any single window.
 * @param {LimitWindow[]} windows
 * @returns {LimitWindow|null}
 */
function soonestResetWindow(windows) {
  let best = null;
  let bestTime = Infinity;
  for (const w of windows || []) {
    if (!w || !w.resetsAt) continue;
    const t = new Date(w.resetsAt).getTime();
    if (!Number.isFinite(t)) continue;
    if (t < bestTime) {
      bestTime = t;
      best = w;
    }
  }
  return best;
}

/**
 * A window whose resetsAt is already in the past describes a limit period that
 * has ended — its utilization no longer says anything about the CURRENT period
 * (the source that wrote it just hasn't produced a fresh reading yet), so no
 * consumer may present it as the current percentage.
 * @param {LimitWindow} w
 * @param {Date} now
 * @returns {boolean}
 */
export function isExpiredWindow(w, now) {
  if (!w || !w.resetsAt) return false;
  const t = new Date(w.resetsAt).getTime();
  return Number.isFinite(t) && t <= now.getTime();
}

/**
 * Picks the window with the highest utilization from a provider's windows.
 * @param {LimitWindow[]} windows
 * @returns {LimitWindow|null}
 */
function maxUtilizationWindow(windows) {
  let best = null;
  for (const w of windows || []) {
    if (typeof w.utilization !== 'number') continue;
    if (!best || w.utilization > best.utilization) best = w;
  }
  return best;
}

/**
 * Returns true for any window that belongs to Codex Spark usage tracking.
 * @param {LimitWindow} w
 * @returns {boolean}
 */
function isSparkWindow(w) {
  if (!w) return false;
  const key = (w.key || '').toLowerCase();
  const label = (w.label || '').toLowerCase();
  return key.includes('spark') || label.includes('spark');
}

/**
 * Picks the primary display window for Claude:
 * If weekly usage (seven_day) is >= 90%, returns the weekly window.
 * Otherwise, returns the 5-hour window (five_hour) if available, falling back to weekly/maxWindow.
 * @param {LimitWindow[]} liveWindows
 * @param {LimitWindow|null} maxWindow
 * @returns {LimitWindow|null}
 */
function getClaudeDisplayWindow(liveWindows, maxWindow) {
  const weekly =
    liveWindows.find((w) => w.key === 'seven_day') ||
    liveWindows.find((w) => (w.label || '').toLowerCase().includes('week'));
  if (weekly && typeof weekly.utilization === 'number' && weekly.utilization >= 90) {
    return weekly;
  }
  const fiveHour =
    liveWindows.find((w) => w.key === 'five_hour') ||
    liveWindows.find((w) => (w.label || '').toLowerCase().includes('5-hour'));
  if (fiveHour) return fiveHour;
  return weekly || maxWindow;
}

/**
 * Builds the { text, tooltip, attention } menubar summary.
 * @param {object} config
 * @param {Record<string, ProviderState>} providerStates
 * @param {string} generatedAt
 * @param {Record<string, Set<string>>} [suspectSets]  Per-provider suspect window keys
 *   (see detectSuspectWindows), precomputed by buildStatus so this stays db-free.
 */
function buildMenubar(config, providerStates, generatedAt, suspectSets = {}) {
  const now = new Date(generatedAt);
  const labels = (config.menubar && config.menubar.providerLabels) || {};
  const thresholds =
    Array.isArray(config.alertThresholds) && config.alertThresholds.length
      ? config.alertThresholds
      : [80, 95];
  const attentionThreshold = Math.min(...thresholds);

  const parts = [];
  const tooltipClauses = [];
  let attention = false;

  for (const name of Object.keys(providerStates)) {
    if (!(config.providers && config.providers[name] && config.providers[name].enabled)) continue;
    const state = providerStates[name] || {};
    const label = labels[name] || name.charAt(0).toUpperCase();
    const dName = displayName(name);
    const suspectSet = suspectSets[name] || new Set();
    // Expired windows describe a limit period that already ended, and suspect windows
    // look frozen on a stale local snapshot — neither may be shown as current, in the
    // bar text or the attention flag.
    const liveWindows = (state.windows || []).filter(
      (w) => !isExpiredWindow(w, now) && !suspectSet.has(w.key) && w.limitReached !== true && Number.isFinite(w.utilization) && w.utilization >= 0 && w.utilization <= 100
    );
    const maxWindow = maxUtilizationWindow(liveWindows);

    // Antigravity prefers its gemini_bucket window; Codex prefers non-Spark windows;
    // Claude shows weekly at >= 90%, otherwise 5-hour.
    const nonSparkWindows = liveWindows.filter((w) => !isSparkWindow(w));
    const displayWindow =
      name === 'antigravity'
        ? maxUtilizationWindow(liveWindows.filter((w) => w.key?.startsWith('gemini')))
        : name === 'codex'
        ? maxUtilizationWindow(nonSparkWindows) || maxWindow
        : name === 'claude'
        ? getClaudeDisplayWindow(liveWindows, maxWindow)
        : maxWindow;

    if (maxWindow && maxWindow.utilization >= attentionThreshold) attention = true;

    if (state.ok !== true || state.stale || !displayWindow) {
      parts.push(`${label} –%`);
      const rawMax = maxUtilizationWindow(state.windows);
      if (!state.stale && rawMax && isExpiredWindow(rawMax, now)) {
        const resetAt = formatFriendly(rawMax.resetsAt, now);
        tooltipClauses.push(
          resetAt
            ? `${dName} – (limit window reset ${resetAt}; waiting for a fresh reading)`
            : `${dName} – (limit window reset; waiting for a fresh reading)`
        );
      } else if (!state.stale && rawMax && suspectSet.has(rawMax.key)) {
        tooltipClauses.push(`${dName} – (official number looks stuck; run claude in Terminal to refresh)`);
      } else if (name === 'claude' && state.meta?.loginPresentButMidRefresh) {
        tooltipClauses.push(`${dName}: waiting for Claude Code to finish refreshing its login`);
      } else if (name === 'claude' && (state.meta?.authFailed || state.stale)) {
        tooltipClauses.push(`${dName} – (sign-in expired; run claude in Terminal, then /login)`);
      } else {
        const asOf = formatFriendly(state.lastSuccessAt, now);
        tooltipClauses.push(
          asOf ? `${dName} – (as of ${asOf})` : `${dName} – (no data yet)`
        );
      }
    } else {
      const pct = Math.round(displayWindow.utilization);
      // Soonest-future reset across all of this provider's live (non-expired,
      // non-suspect) windows — not necessarily displayWindow's own reset — so
      // the compact countdown always reflects the next thing to actually change.
      const soonest = soonestResetWindow(liveWindows);
      const compactCountdown = soonest ? formatCountdownCompact(soonest.resetsAt, now) : null;
      parts.push(compactCountdown ? `${label} ${pct}% ↻${compactCountdown}` : `${label} ${pct}%`);
      const windowLabel = String(displayWindow.label || displayWindow.key || '').toLowerCase();
      const resets = formatFriendly(displayWindow.resetsAt, now);
      const soonestCountdown = soonest ? formatCountdownWords(soonest.resetsAt, now) : null;
      const resetClause = resets
        ? soonestCountdown
          ? `resets ${resets} · ${soonestCountdown}`
          : `resets ${resets}`
        : null;
      // Honesty note for the vscdb snapshot path: the % shown is real (the IDE just
      // isn't running right now), but say when that cached reading was actually taken.
      const snapshotAt = state.source === ANTIGRAVITY_VSCDB_SOURCE ? state.meta && state.meta.snapshotAt : null;
      const snapshotFriendly = snapshotAt ? formatFriendly(snapshotAt, now) : null;
      const snapshotClause = snapshotFriendly ? `as of ${snapshotFriendly}` : null;
      const clauses = [resetClause, snapshotClause].filter(Boolean).join(' · ');
      tooltipClauses.push(
        clauses
          ? `${dName} ${windowLabel} ${pct}% (${clauses})`
          : `${dName} ${windowLabel} ${pct}%`
      );
    }
  }

  return {
    text: parts.join(' · '),
    tooltip: tooltipClauses.join('; '),
    attention,
  };
}

/**
 * Finds this provider's weekly limit window (the one whose reset date anchors
 * the "past week" period) and returns the local calendar day the window
 * started — i.e. resetsAt minus 7 days. Falls back to a rolling 7-days-ago
 * (from `now`) when no live weekly window with a resetsAt exists, e.g.
 * Claude's statusline fallback source which reports windows with a null
 * resetsAt.
 * @param {string} providerName
 * @param {ProviderState} state
 * @param {Date} now
 * @returns {string} local YYYY-MM-DD cutoff day
 */
function weeklyWindowCutoffDay(providerName, state, now) {
  const weeklyKey = providerName === 'claude' ? 'seven_day' : providerName === 'codex' ? 'secondary' : null;
  const w = (state.windows || []).find(
    (win) => win && ((weeklyKey && win.key === weeklyKey) || win.label === 'Weekly')
  );
  if (w && w.resetsAt) {
    const resetMs = new Date(w.resetsAt).getTime();
    if (Number.isFinite(resetMs)) {
      return localDateStr(new Date(resetMs - 7 * 86400000));
    }
  }
  return localDateStr(new Date(now.getTime() - 7 * 86400000));
}

/**
 * Builds providers.<name>.weeklyModels: each model's (input+output) token
 * total over the past weekly-reset-aligned window, sorted by tokens
 * descending. Codex always lists every catalog model (0 tokens if unused),
 * followed by any future/unrecognised raw ids as independent rows. Claude
 * lists whatever models actually have rows. Antigravity has no daily_rollups rows at all
 * (it publishes no tokens) and instead reports a sampled `weeklyPercent` per model — see
 * antigravityWeeklyModels below. Any db error yields [] — this must never block
 * status.json, same defensive style as the todayTotals call above.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} name
 * @param {ProviderState} state
 * @param {Date} now
 * @returns {Array<{model:string, tokens:number}>}
 */
function computeWeeklyModels(db, name, state, now) {
  try {
    if (name === 'antigravity') return antigravityWeeklyModels(db, state);
    const cutoff = weeklyWindowCutoffDay(name, state, now);
    const rows = weeklyModelTotals(db, name, cutoff);
    if (name !== 'codex' && !rows.length) return [];

    if (name === 'codex') {
      const byModel = new Map(rows.map((r) => [r.model, r.tokens]));
      const knownIds = new Set(CODEX_MODEL_CATALOG.map((entry) => entry.id));
      const named = CODEX_MODEL_CATALOG.map((entry) => ({
        model: entry.label,
        tokens: byModel.get(entry.id) || 0,
      }));
      const extras = rows
        .filter((r) => !knownIds.has(r.model))
        .map((r) => ({ model: formatModelName(r.model), tokens: r.tokens }))
        .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
      return [...named, ...extras];
    }

    return rows
      .filter((r) => r.tokens > 0)
      .map((r) => ({ model: formatModelName(r.model), tokens: r.tokens }))
      .sort((a, b) => b.tokens - a.tokens);
  } catch {
    // defensive: weekly per-model breakdown is a nice-to-have, never block status.json
    return [];
  }
}

/**
 * Antigravity's per-model weekly breakdown, as a share of its weekly limits rather than
 * tokens — it publishes no token counts, so there is nothing to sum. Each figure is
 * sampled: the collector compares consecutive weekly readings and credits the movement to
 * the model the IDE had selected (see recordAntigravityQuotaSample). Movement it cannot
 * place is kept, labelled, and shown rather than dropped, so the rows still account for
 * everything the pools actually lost.
 *
 * Rows are scoped to the weekly windows currently in effect, so the list empties by itself
 * when a new week starts.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ProviderState} state
 * @returns {Array<{model:string, weeklyPercent:number}>}
 */
function antigravityWeeklyModels(db, state) {
  const weekResets = (state.windows || [])
    .filter((w) => typeof w.key === 'string' && w.key.endsWith('_weekly_bucket'))
    .map((w) => w.resetsAt)
    .filter(Boolean);

  // Unattributed movement is tracked per pool, so fold the pools' unattributed rows
  // together into the single row Anthony sees.
  const byModel = new Map();
  for (const row of antigravityWeeklyByModel(db, weekResets)) {
    const model = row.model || 'Not attributed';
    byModel.set(model, (byModel.get(model) || 0) + row.percent);
  }

  return [...byModel.entries()]
    .map(([model, percent]) => ({ model, weeklyPercent: Math.round(percent * 10) / 10 }))
    .filter((r) => r.weeklyPercent > 0)
    .sort((a, b) => b.weeklyPercent - a.weeklyPercent || a.model.localeCompare(b.model));
}

/** @param {import('node:sqlite').DatabaseSync|undefined} db @param {string} provider */
function latestTurnSummary(db, provider) {
  if (!db) return null;
  try {
    const row = latestTurnMetric(db, provider);
    if (!row) return null;
    return {
      model: formatModelName(row.model),
      effort: row.effort ?? null,
      speedMode: row.speed_mode ?? null,
      outputTokensPerSec: row.output_tokens_per_sec == null ? null : Number(row.output_tokens_per_sec),
      timeToFirstTokenMs: row.time_to_first_token_ms == null ? null : Number(row.time_to_first_token_ms),
      durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
      outputTokens: Number(row.output_tokens) || 0,
      completedAt: row.completed_at || row.started_at || null,
    };
  } catch {
    return null;
  }
}

const EMPTY_TODAY = Object.freeze({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheCreation: 0,
  byModel: {},
});

/**
 * Builds the full status.json object.
 * @param {object} params
 * @param {object} params.config             parsed config.json
 * @param {Record<string, ProviderState>} params.providerStates
 * @param {import('node:sqlite').DatabaseSync} [params.db]
 * @param {Array<{provider:string, windowKey:string, threshold:number, firedAt:string}>} [params.alerts]
 * @returns {object} the status.json object
 */
export function buildStatus({ config, providerStates, db, alerts }) {
  const generatedAt = new Date().toISOString();
  const now = new Date(generatedAt);
  const day = localDateStr(now);

  /** @type {Record<string, object>} */
  const providers = {};
  /** @type {Record<string, Set<string>>} */
  const suspectSets = {};
  for (const [name, state] of Object.entries(providerStates || {})) {
    let today = EMPTY_TODAY;
    if (db) {
      try {
        const t = todayTotals(db, name, day);
        if (t) today = t;
      } catch {
        // defensive: today totals are a nice-to-have, never block status.json
      }
    }
    const meta = state.meta || {};
    const suspectSet = detectSuspectWindows(db, name, state, config, now);
    suspectSets[name] = suspectSet;
    providers[name] = {
      ok: Boolean(state.ok),
      stale: Boolean(state.stale),
      lastSuccessAt: state.lastSuccessAt || null,
      plan: meta.plan ?? null,
      creditUsage: meta.creditUsage ?? null,
      availableModels: meta.availableModels ?? null,
      model: meta.model ?? null,
      contextWindow: meta.contextWindow ?? null,
      // Only meaningful on the vscdb snapshot source: the cached file's own mtime, i.e.
      // when the underlying numbers were actually captured (may be well before lastSuccessAt,
      // which is now the read time so a closed IDE isn't wrongly flagged stale).
      snapshotAt: meta.snapshotAt ?? null,
      error: state.error || meta.authError || null,
      authFailed: Boolean(meta.authFailed),
      parseErrors: state.parseErrors || 0,
      windows: (state.windows || []).map((w) => {
        /** @type {LimitWindow & {expired?: boolean}} */
        const win = {
          key: w.key,
          label: w.label,
          utilization: w.utilization,
          resetsAt: w.resetsAt ?? null,
          expired: isExpiredWindow(w, now),
          // Precomputed formatting so the Swift menu bar doesn't need its own
          // date-math for the common case — dashboard keeps computing these
          // client-side too (it re-renders live) and ignores these fields.
          resetsFriendly: formatFriendly(w.resetsAt, now),
          resetsCountdown: formatCountdownWords(w.resetsAt, now),
        };
        if (w.windowMinutes !== undefined) win.windowMinutes = w.windowMinutes;
        // The provider's own availability flag. A percentage cannot say "this pool
        // is refusing calls right now", and a 0 percent window that is nonetheless
        // refused is exactly the case that misled routing on 2026-09-03.
        if (w.limitReached === true) win.limitReached = true;
        if (Array.isArray(w.models)) win.models = w.models;
        if (suspectSet.has(w.key)) win.suspect = true;
        return win;
      }),
      extraUsage: meta.extraUsage ?? null,
      source: state.source ?? null,
      hint: meta.hint || providerHint(name, state, suspectSet),
      credits: meta.credits ?? null,
      today,
      weeklyModels: db ? computeWeeklyModels(db, name, state, now) : [],
      latestTurn: latestTurnSummary(db, name),
    };
  }

  return {
    schemaVersion: 1,
    generatedAt,
    dashboardUrl: `http://127.0.0.1:${config.port}`,
    providers,
    alerts: alerts || [],
    menubar: buildMenubar(config, providerStates || {}, generatedAt, suspectSets),
  };
}

/**
 * Atomically writes status.json (unique hidden temp file, then rename; the
 * temp file is removed and the error rethrown if the write fails).
 * @param {string} dataDir
 * @param {object} statusObj
 */
export function writeStatus(dataDir, statusObj) {
  writeFileAtomicSync(path.join(dataDir, 'status.json'), JSON.stringify(statusObj, null, 2));
}
