// @ts-check
/**
 * Lane Planner pool badges: the per-model pool percentage badge, the reset
 * countdown text and the countdown tick that refreshes it in place. Moved
 * verbatim from app.js by the app.js split
 * (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md). countdownNodeRefs and
 * countdownTimerHandle are assigned only in this module; renderTray writes
 * the refs through setCountdownNodeRefs (allowlisted substitution 1).
 * Imports nothing from the plan's allowed cycle, so it loads below it.
 */
import { poolStateFor } from './rules.js';
import { state } from './state.js';

// ---------------------------------------------------------------------
// Pool badge rendering
// ---------------------------------------------------------------------

/** Coordinator ruling (2026-09-06 plan critique, countdown): this is the
 * client-side fallback only, used when the server sent neither
 * resetsFriendly nor resetsCountdown (see poolBadgeInfo, and rules.js's
 * poolStateFor which carries those two straight off the status.json
 * window). A past, missing, or invalid resetsAt renders nothing extra -
 * '', never a placeholder string - since there is nothing true left to
 * say about a reset that has already happened or was never known. */
export function formatResetCountdown(resetsAt, now = new Date()) {
  if (!resetsAt) return '';
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0) return '';
  const diffMins = Math.floor(diffMs / 60000);
  const hours = Math.floor(diffMins / 60);
  const mins = diffMins % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return `resets in ${days}d ${String(remHours).padStart(2, '0')}h`;
  }
  return `resets in ${hours}h ${String(mins).padStart(2, '0')}m`;
}

/** Coordinator ruling (2026-09-06 plan critique, countdown): prefers the
 * server's own precomputed resetsFriendly/resetsCountdown text (see
 * rules.js's poolStateFor and pushPoolWarnings, which compose them the
 * same way: "<friendly>" or "<friendly> (<countdown>)") over a client
 * re-derivation, since the server can know things a client clock cannot
 * (partial windows, provider-specific reset semantics). Returns null
 * when the server sent neither, so the caller knows to fall back to
 * formatResetCountdown(resetsAt) instead. */
export function serverCountdownText(state_) {
  if (state_.resetsFriendly && state_.resetsCountdown) return `${state_.resetsFriendly} (${state_.resetsCountdown})`;
  if (state_.resetsFriendly) return state_.resetsFriendly;
  if (state_.resetsCountdown) return state_.resetsCountdown;
  return null;
}

export function poolBadgeInfo(modelId) {
  let state_ = { percent: null, resetsAt: null, unknown: true, reason: '', resetsFriendly: null, resetsCountdown: null };
  try {
    state_ = poolStateFor(modelId, state.status);
  } catch {
    state_ = { percent: null, resetsAt: null, unknown: true, reason: 'rules module error', resetsFriendly: null, resetsCountdown: null };
  }
  const fromServer = serverCountdownText(state_);
  const countdown = fromServer !== null ? fromServer : formatResetCountdown(state_.resetsAt);
  if (state_.unknown || state_.percent === null || state_.percent === undefined) {
    return { text: 'unknown', countdown, level: 'unknown' };
  }
  const pct = Math.round(state_.percent);
  let level = 'ok';
  if (pct >= 100) level = 'full';
  else if (pct >= 80) level = 'high';
  return { text: `${pct}%`, countdown, level };
}

// Coordinator ruling (2026-09-06 plan critique, countdown): the ticking
// countdown writes textContent into the DOM nodes renderTray already
// built for it - held here by reference - rather than re-querying the
// DOM every tick. renderTray refreshes this list every time it rebuilds
// the tray (the old nodes it replaces are simply dropped); renderBoard
// cancels whatever tick is running against the previous list and starts
// a fresh one against this one, so a tick never writes into a detached
// node and no render ever accumulates a second timer. The tick period
// matches pollStatus's own interval (see boot()) rather than inventing a
// faster cadence, so this folds into the existing 60 second poll instead
// of running alongside a second one.
const COUNTDOWN_TICK_MS = 60000;
let countdownNodeRefs = [];
let countdownTimerHandle = null;

/** Pure(-ish) tick body, exported so a test can drive it directly against
 * a stub node list without a real timer or a rendered DOM: writes each
 * ref's current pool countdown text into `ref.node.textContent` and
 * nothing else - no re-render, no focus change, no DOM query. */
export function tickCountdownNodes(nodeRefs) {
  for (const ref of nodeRefs || []) {
    if (!ref || !ref.node || !ref.modelId) continue;
    ref.node.textContent = poolBadgeInfo(ref.modelId).countdown;
  }
}

function updateCountdownBadges() {
  tickCountdownNodes(countdownNodeRefs);
}

/** Called by renderBoard (see below) on every render: cancels the
 * previous tick (if any) so it can never fire again against nodes this
 * render just replaced, then starts a fresh one against whatever
 * renderTray most recently populated `countdownNodeRefs` with. */
function restartCountdownTick() {
  if (countdownTimerHandle !== null) {
    clearInterval(countdownTimerHandle);
    countdownTimerHandle = null;
  }
  countdownTimerHandle = setInterval(updateCountdownBadges, COUNTDOWN_TICK_MS);
}

/** Lets renderTray (app.js until Section 4, then board.js) replace the node
 * refs the countdown tick walks, since countdownNodeRefs lives here. */
export function setCountdownNodeRefs(refs) {
  countdownNodeRefs = refs;
}

export { countdownNodeRefs, restartCountdownTick };
