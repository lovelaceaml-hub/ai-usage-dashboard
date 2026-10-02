// @ts-check
/**
 * Lane Planner page: lay out critic/writer/researcher lanes on model cards,
 * see rule warnings live, preview the generated plan markdown and kickoff
 * prompt, and write the plan file through the fenced Write API.
 *
 * Vanilla ES module, no build step, no dependency. Builds against Lane 1's
 * settled interfaces (./catalog.js, ./rules.js, ./generator.js) by name only;
 * it does not assume anything about their internals beyond what the work
 * order's Settled interfaces section states.
 *
 * Until Lane 3's server routes exist, this page can be verified standalone
 * with the ?mock=1 query flag, which routes every /api/... call to an
 * in-page mock (see mockFetch()). Without that flag every call is real: a
 * failure shows a visible error in the page and never fabricates success.
 */
import { isDialogOpen } from './dialogs.js';
import { PLAN_ID_HELP, announce, slugify, todayStamp, validatePlanId } from './util.js';
import { clearApiError, copyText, showApiError } from './focus.js';
import { MOCK_ENABLED, apiFetch, runViewFetchJson } from './api.js';
import { state } from './state.js';
import { buildLayout, toApiLayout } from './layout.js';
import { renderAll } from './board.js';
import { addTeam } from './teams-strip.js';
import { handleChartLayoutChange, initChartMode, initView } from './view.js';
import { clearSelection } from './selection.js';
import { renderPreview } from './preview.js';
import { toggleLayoutsMenu } from './layouts-menu.js';
import { initWriteDialog } from './write-dialog.js';

// Names app.js exported before the split that now live in split modules
// (the app.js split keeps every export, fixed decision 3).
export { makeTeamFallback, parsePlanTeams } from './teams.js';
export { resolveFocusKey } from './focus.js';
export { fetchJson, mockPlan, mockRun, runViewFetchJson } from './api.js';
export { makeSlot } from './state.js';
export { buildLayoutForSave, toSavedLayoutPayload } from './layout.js';
export { swapSlotWithFallback } from './warnings.js';
export { formatResetCountdown, poolBadgeInfo, serverCountdownText, tickCountdownNodes } from './pool-badges.js';
export { assignToSlot, defaultFallbackFor, findSlot } from './assign.js';
export { addTeam, deleteTeam, renderTeamsStrip } from './teams-strip.js';
export { VIEW_KEY, applyChartMode, applyView, handleChartLayoutChange, initView } from './view.js';
export { ownedPathsDisabledFor, removeLastRemovableSlot, writeStatusFor } from './slot.js';
export { applySavedLayout, isBoardNotEmpty, loadPlanIntoBoard, loadPreset, parsePlanLanes, stubParsePlanLanes } from './layouts-menu.js';

// chartInstance, chartMode, setChartMode, runViewInstance and
// syncPlanIdValidity are not baseline exports: they are the split's own
// structure. board.js reads chartInstance; view.js reads both chart lets and
// writes the mode through the setter; layouts-menu.js reads the mounted run view and revalidates
// the plan id field. All of them stay here with the run-view and chart
// mounting and the plan identity fields, so unlike a temporary export
// nothing later removes them.
export { chartInstance, chartMode, runViewInstance, syncPlanIdValidity };

let runViewMountFn = null;
try {
  const runViewMod = await import('./run-view.js');
  if (typeof runViewMod.mountRunView === 'function') {
    runViewMountFn = runViewMod.mountRunView;
  }
} catch {
  // run-view.js is built in parallel in Lane 3; graceful fallback in isolation
}

export function mountRunView(container, options) {
  if (!container) {
    throw new Error('container element is required');
  }
  const opts = options || { fetchJson: runViewFetchJson };
  if (typeof runViewMountFn === 'function') {
    return runViewMountFn(container, opts);
  }
  return null;
}

let teamChartMountFn = null;
try {
  const teamChartMod = await import('./team-chart.js');
  if (typeof teamChartMod.mountTeamChart === 'function') {
    teamChartMountFn = teamChartMod.mountTeamChart;
  }
} catch {
  // team-chart.js is built in parallel in Lane 2; graceful fallback in isolation
}

export function mountTeamChart(container, options) {
  if (!container) {
    throw new Error('container element is required');
  }
  if (typeof teamChartMountFn === 'function') {
    return teamChartMountFn(container, options);
  }
  return null;
}

let runViewInstance = null;
let chartInstance = null;
let chartMode = 'planned';

export function getRunViewInstance() {
  return runViewInstance;
}

export function getChartInstance() {
  return chartInstance;
}

export function setChartInstanceForTests(instance) {
  chartInstance = instance;
}

/** view.js's applyChartMode sets the mode; chartMode lives here with
 * chartInstance and the chart mounting, and a module may not assign
 * another module's let (plan Interfaces, setter substitution 2). */
export function setChartMode(mode) {
  chartMode = mode;
}

/** Coordinator ruling (2026-09-06 plan critique, run view mount contract):
 * mountRunView's defaultRunTreePath is `<targetDocsDir>/runs/<planId>` when
 * the page has both, else null. Pure so boot()'s wiring is unit testable
 * without a real DOM. */
export function computeDefaultRunTreePath(targetDocsDir, planId) {
  if (!targetDocsDir || !planId) return null;
  return `${targetDocsDir}/runs/${planId}`;
}

export function getRunTreePath() {
  const input = document.getElementById('run-tree-path-input');
  const typedPath = input && typeof input.value === 'string' ? input.value.trim() : '';
  return typedPath || computeDefaultRunTreePath(state.targetDocsDir, state.planId);
}

// ---------------------------------------------------------------------
// Status polling
// ---------------------------------------------------------------------

async function pollStatus() {
  const res = await apiFetch('/api/status');
  if (res.ok && res.json) {
    state.status = res.json;
    clearApiError();
    renderAll();
    await refreshTrackRecords();
  } else if (!MOCK_ENABLED) {
    // Track-record badges (Results plan, Lane 3): a failed status poll
    // also drops any track records already shown, so no stale badge
    // outlives the collector, and the next good poll loads them afresh.
    clearTrackRecords();
    // No fabricated pool data: cards keep showing "unknown" (see
    // poolBadgeInfo, which already treats a missing state.status as
    // unknown), and the failure is surfaced rather than hidden.
    showApiError('Could not load pool status from /api/status. Pool badges show "unknown" until this succeeds.');
  }
}

/** Track-record badges (Results plan, Lane 3): loads GET
 * /api/results?days=30 into state.results at most once every five
 * minutes, only after a successful status poll, and re-renders when the
 * answer changed. Any failure (route missing, collector down, an
 * unexpected shape) leaves state.results null, which shows no badge at
 * all rather than a stale or invented number. */
function clearTrackRecords() {
  state.resultsCheckedAt = 0;
  if (state.results) {
    state.results = null;
    renderAll();
  }
}

async function refreshTrackRecords(now = Date.now()) {
  if (state.resultsCheckedAt && now - state.resultsCheckedAt < 5 * 60 * 1000) return;
  state.resultsCheckedAt = now;
  const res = await apiFetch('/api/results?days=30');
  const next = res.ok && res.json && res.json.helperJobs && Array.isArray(res.json.helperJobs.groups) ? res.json : null;
  const changed = JSON.stringify(next) !== JSON.stringify(state.results || null);
  state.results = next;
  if (changed) renderAll();
}

// ---------------------------------------------------------------------
// Theme toggle (mirrors the main dashboard's app.js pattern)
// ---------------------------------------------------------------------

const THEME_KEY = 'ai-usage-dashboard:theme';
function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  document.querySelectorAll('.theme-toggle button').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.getAttribute('data-set-theme') === (theme || '')));
  });
}
function initTheme() {
  const saved = localStorage.getItem(THEME_KEY) || '';
  applyTheme(saved);
  document.querySelectorAll('.theme-toggle button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.getAttribute('data-set-theme') || '';
      localStorage.setItem(THEME_KEY, theme);
      applyTheme(theme);
    });
  });
}

// ---------------------------------------------------------------------
// Global keyboard: Escape clears selection wherever focus is
// ---------------------------------------------------------------------

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && (state.selectedCardId || state.selectedSlotUid)) {
    clearSelection();
    renderAll();
  }
});

// ---------------------------------------------------------------------
// Plan title / plan id fields
// ---------------------------------------------------------------------

/** Reflects state.planId's validity onto the plan id input and its inline
 * error message. Called from both the field's own input handler and from
 * applySavedLayout, since a loaded plan id might not match the pattern. */
function syncPlanIdValidity() {
  const idInput = /** @type {HTMLInputElement} */ (document.getElementById('plan-id-input'));
  const idError = document.getElementById('plan-id-error');
  const valid = validatePlanId(state.planId);
  if (idInput) idInput.setAttribute('aria-invalid', valid ? 'false' : 'true');
  if (idError) {
    if (valid) {
      idError.setAttribute('hidden', '');
      idError.textContent = '';
    } else {
      idError.textContent = PLAN_ID_HELP;
      idError.removeAttribute('hidden');
    }
  }
}

function initPlanIdentity() {
  const titleInput = /** @type {HTMLInputElement} */ (document.getElementById('plan-title-input'));
  const idInput = /** @type {HTMLInputElement} */ (document.getElementById('plan-id-input'));
  if (titleInput) titleInput.value = state.title;
  if (idInput) idInput.value = state.planId;
  syncPlanIdValidity();

  titleInput?.addEventListener('input', (ev) => {
    state.title = /** @type {HTMLInputElement} */ (ev.target).value;
    const heading = document.querySelector('.lp-header__title');
    if (heading) heading.textContent = state.title || 'Lane Planner';
    // Plan id auto-derives from the title until the user edits it directly
    // (state.planIdEdited flips true the first time they type in that
    // field); once edited, their value is authoritative and never
    // overwritten by a later title change.
    if (!state.planIdEdited) {
      state.planId = `${todayStamp()}-${slugify(state.title)}`;
      if (idInput) idInput.value = state.planId;
    }
    syncPlanIdValidity();
    renderPreview();
  });

  idInput?.addEventListener('input', (ev) => {
    state.planIdEdited = true;
    state.planId = /** @type {HTMLInputElement} */ (ev.target).value;
    syncPlanIdValidity();
    renderPreview();
  });
}

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------

/** Pure predicate behind the Layouts panel's click-outside-to-close
 * listener (2026-09-06 landing review finding). A click only counts as
 * "outside" the panel when it is not the toggle button, not inside the
 * panel itself, and not inside (or the cause of) an open dialogs.js
 * dialog. That last condition matters because a promptDialog is
 * appended to document.body - a sibling of the panel, never a
 * descendant of it - so panel.contains(...) alone misclassifies every
 * click inside the open "Save current as..." prompt as an outside click
 * and hides the panel out from under it while the dialog is still
 * showing (the actual bug this fixes: the dialog's own opener button
 * then sits inside a `[hidden]`/`display:none` panel when the dialog's
 * native focus restore tries to return focus to it, so focus silently
 * lands on `<body>` instead).
 *
 * `targetInsideDialog` and `aDialogIsOpen` are passed in as plain
 * booleans (computed by the caller from `ev.target` and
 * `isDialogOpen()`) rather than this function touching the DOM itself,
 * so it stays a pure function of plain values and is directly unit
 * testable without a DOM. Both are checked (not just one) as
 * belt-and-braces: `aDialogIsOpen` alone would ignore every click while
 * any dialog is open even if `ev.target` did resolve as inside the
 * panel; `targetInsideDialog` alone would miss a dialog-caused
 * side-effect click that does not itself carry a `.closest('dialog')`
 * target.
 *
 * `targetDisconnected` (2026-09-06 second landing review finding) is
 * `target.isConnected === false`: a Layouts row action (Delete, or Load
 * before it hides the menu) calls toggleLayoutsMenu(...) inside its own
 * handler, which can rebuild the panel (wiping and recreating every row)
 * before this click finishes bubbling to document - by the time this
 * listener runs, `ev.target` (the very button just clicked) may already
 * be detached from the document, so `panelEl.contains(target)` reads
 * false even though the click plainly originated inside the panel. A
 * disconnected target is treated the same as "inside": there is nothing
 * left to test containment against, so the safe reading is "not
 * outside" rather than defaulting to "outside" and closing the panel
 * out from under the very action that is still completing. Each
 * Layouts row button's own handler additionally calls
 * ev.stopPropagation() (see toggleLayoutsMenu) so this listener never
 * even sees a row click in the first place; this check is the
 * belt-and-braces half of that fix. */
export function isOutsideLayoutsMenuClick(target, panelEl, btnEl, targetInsideDialog, aDialogIsOpen, targetDisconnected) {
  if (targetInsideDialog || aDialogIsOpen || targetDisconnected) return false;
  if (target === btnEl) return false;
  if (panelEl && typeof panelEl.contains === 'function' && panelEl.contains(target)) return false;
  return true;
}

function initHeaderFields() {
  document.getElementById('copy-kickoff-btn')?.addEventListener('click', async () => {
    const text = document.getElementById('kickoff-preview')?.textContent || '';
    const ok = await copyText(text);
    announce(ok ? 'Kickoff prompt copied.' : 'Copy failed. Select the text and copy it manually.');
  });
  document.getElementById('add-team-btn')?.addEventListener('click', () => addTeam());
  document.getElementById('layouts-menu-btn')?.addEventListener('click', () => toggleLayoutsMenu());
  document.addEventListener('click', (ev) => {
    const panel = document.getElementById('layouts-menu-panel');
    const btn = document.getElementById('layouts-menu-btn');
    if (!panel || panel.hasAttribute('hidden')) return;
    const targetInsideDialog = !!(ev.target && typeof ev.target.closest === 'function' && ev.target.closest('dialog'));
    const targetDisconnected = !!(ev.target && ev.target.isConnected === false);
    if (!isOutsideLayoutsMenuClick(ev.target, panel, btn, targetInsideDialog, isDialogOpen(), targetDisconnected)) return;
    toggleLayoutsMenu(false);
  });
  /* 2026-09-22: Escape closes the Layouts menu, restores aria-expanded and
   * hands focus back to the toggle. Before this, the page had no Escape
   * handler for the menu at all, so a keyboard or screen reader user could
   * only dismiss it by clicking somewhere else.
   *
   * Registered in the capture phase (the `true` below) so it runs before
   * the global selection-clearing Escape listener, which is a bubble-phase
   * listener on document registered while this module loads. Capture always
   * precedes bubble, so registration order does not matter. The
   * stopPropagation() then keeps a single Escape from both closing the menu
   * and clearing a card or slot selection: the topmost thing wins, and a
   * second Escape clears the selection as it always did.
   *
   * A dialog opened over the menu (Save current as..., Delete) owns Escape
   * first, so this stands aside while isDialogOpen() is true and lets the
   * native <dialog> close itself. toggleLayoutsMenu(false) is synchronous
   * on its close path (it only sets `hidden` and aria-expanded before
   * returning), so the panel is already hidden by the time focus moves. */
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const panel = document.getElementById('layouts-menu-panel');
    if (!panel || panel.hasAttribute('hidden')) return;
    if (isDialogOpen()) return;
    ev.stopPropagation();
    toggleLayoutsMenu(false);
    document.getElementById('layouts-menu-btn')?.focus();
  }, true);
}

async function boot() {
  initTheme();
  initView();
  initHeaderFields();
  initPlanIdentity();
  initWriteDialog();
  const runViewContainer = document.getElementById('run-view');
  if (runViewContainer) {
    try {
      const defaultRunTreePath = computeDefaultRunTreePath(state.targetDocsDir, state.planId);
      runViewInstance = mountRunView(runViewContainer, { fetchJson: runViewFetchJson, defaultRunTreePath });
    } catch {
      // Graceful isolation
    }
  }
  const chartContainer = document.getElementById('team-chart-container');
  if (chartContainer) {
    try {
      chartInstance = mountTeamChart(chartContainer, {
        getLayout: () => toApiLayout(buildLayout()),
        onLayoutChange: handleChartLayoutChange,
        fetchJson: runViewFetchJson,
        getRunTreePath,
      });
    } catch {
      // Graceful isolation
    }
  }
  initChartMode();
  // renderAll() -> renderBoard() already starts the countdown tick (see
  // restartCountdownTick) at the same COUNTDOWN_TICK_MS/60000 cadence as
  // pollStatus below - one interval per concern, both on the existing 60
  // second poll's cadence, per the coordinator's 2026-09-06 ruling.
  renderAll();
  await pollStatus();
  setInterval(pollStatus, 60000);
}

boot();

// ---------------------------------------------------------------------
// Test-only exports. index.html never imports any of these by name (it
// only runs this module for its side effect, `boot()` above); they
// exist so tests/lane-planner-page.test.js can drive the real state
// functions directly as behavior tests (decision 4) instead of
// resorting to source-text regexes for what this lane changed.
// Exporting a name does not change what boot() itself does.
// ---------------------------------------------------------------------
export {
  state,
  buildLayout,
  toApiLayout,
};
