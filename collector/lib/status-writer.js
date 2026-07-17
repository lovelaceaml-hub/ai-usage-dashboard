// @ts-check
/**
 * Builds and atomically persists data/status.json — the single contract file
 * read by the Swift menu bar app and the web dashboard. Field names in the
 * output object are load-bearing; do not rename them without updating both
 * consumers.
 */

import fs from 'node:fs';
import path from 'node:path';
import { todayTotals, lastUtilizationChangeAt, eventCountSince } from './db.js';

/**
 * @typedef {Object} LimitWindow
 * @property {string} key
 * @property {string} label
 * @property {number} utilization
 * @property {string|null} resetsAt
 * @property {number} [windowMinutes]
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
 *   credits?:({prompt?:{available:number,monthly:number}, flow?:{available:number,monthly:number}}|null)}} meta
 */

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
      const count = eventCountSince(db, providerName, changedAt);
      if (count > 0) suspect.add(w.key);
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
  if (name === 'claude' && state.source === CLAUDE_STATUSLINE_SOURCE) {
    return (
      `Claude's official numbers are coming from a local snapshot${suspectSet.size ? ' and look stuck' : ''}` +
      ` — open Terminal and run claude once to refresh the login; the numbers heal themselves after that.`
    );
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
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(d);
  return `${weekday} ${timeStr}`;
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
      (w) => !isExpiredWindow(w, now) && !suspectSet.has(w.key)
    );
    const maxWindow = maxUtilizationWindow(liveWindows);

    if (maxWindow && maxWindow.utilization >= attentionThreshold) attention = true;

    if (state.stale || !maxWindow) {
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
      } else {
        const asOf = formatFriendly(state.lastSuccessAt, now);
        tooltipClauses.push(
          asOf ? `${dName} – (as of ${asOf})` : `${dName} – (no data yet)`
        );
      }
    } else {
      const pct = Math.round(maxWindow.utilization);
      parts.push(`${label} ${pct}%`);
      const windowLabel = String(maxWindow.label || maxWindow.key || '').toLowerCase();
      const resets = formatFriendly(maxWindow.resetsAt, now);
      tooltipClauses.push(
        resets
          ? `${dName} ${windowLabel} ${pct}% (resets ${resets})`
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
      model: meta.model ?? null,
      contextWindow: meta.contextWindow ?? null,
      error: state.error || null,
      parseErrors: state.parseErrors || 0,
      windows: (state.windows || []).map((w) => {
        /** @type {LimitWindow & {expired?: boolean}} */
        const win = {
          key: w.key,
          label: w.label,
          utilization: w.utilization,
          resetsAt: w.resetsAt ?? null,
          expired: isExpiredWindow(w, now),
        };
        if (w.windowMinutes !== undefined) win.windowMinutes = w.windowMinutes;
        if (Array.isArray(w.models)) win.models = w.models;
        if (suspectSet.has(w.key)) win.suspect = true;
        return win;
      }),
      extraUsage: meta.extraUsage ?? null,
      source: state.source ?? null,
      hint: providerHint(name, state, suspectSet),
      credits: meta.credits ?? null,
      today,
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
 * Atomically writes status.json (write .tmp then rename).
 * @param {string} dataDir
 * @param {object} statusObj
 */
export function writeStatus(dataDir, statusObj) {
  const target = path.join(dataDir, 'status.json');
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(statusObj, null, 2));
  fs.renameSync(tmp, target);
}
