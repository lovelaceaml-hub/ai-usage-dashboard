// @ts-check
/**
 * Lane Planner board: renderBoard(), which builds the three role columns and
 * the integration column and announces the live warning count, and
 * renderAll(), the hub almost every handler calls. Moved verbatim from
 * app.js by the app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md); the
 * board.js split (docs/PLAN-2026-09-BOARD-JS-SPLIT.md) then moved selection,
 * slot lookup and assignment and the preview out in Section 1, the model
 * tray and slot rendering in Section 2, and the columns, the teams strip and
 * the view and chart-mode toggles in Section 3.
 *
 * chartInstance stays imported from app.js because renderAll reads it;
 * chartMode and setChartMode left with applyChartMode (view.js). This module
 * is inside the plan's allowed cycle and must not read a columns.js,
 * teams-strip.js, view.js, tray.js, slot.js, preview.js, warnings.js or
 * app.js binding while it loads, only inside a function.
 */
import { checkLayout } from './rules.js';
import { announce } from './util.js';
import { currentFocusKey, restoreFocus } from './focus.js';
import { state } from './state.js';
import { buildLayout, toApiLayout } from './layout.js';
import { isOverridden, stableSlotUidForWireSlotId } from './warnings.js';
import { restartCountdownTick } from './pool-badges.js';
import { renderTray } from './tray.js';
import { renderColumn, renderIntegrationColumn } from './columns.js';
import { renderTeamsStrip } from './teams-strip.js';
import { renderPreview } from './preview.js';
import { chartInstance } from './app.js';

function renderBoard() {
  // Coordinator ruling (2026-09-06 plan critique, countdown): every board
  // render cancels whatever countdown tick was running against the
  // previous render's tray nodes and starts a fresh one against the
  // current renderTray() call's nodes (renderAll always calls renderTray
  // before renderBoard, so countdownNodeRefs is already current by now).
  restartCountdownTick();
  const layout = buildLayout();
  let warnings = [];
  try {
    warnings = checkLayout(layout, state.status) || [];
  } catch {
    warnings = [];
  }

  const board = document.getElementById('lane-board');
  if (!board) return layout;
  const focusKey = currentFocusKey();
  board.innerHTML = '';
  board.appendChild(renderColumn('critic', 'Critics', layout, warnings));
  board.appendChild(renderColumn('writer', 'Writers', layout, warnings));
  board.appendChild(renderColumn('researcher', 'Researchers', layout, warnings));
  board.appendChild(renderIntegrationColumn(layout, warnings));
  restoreFocus(focusKey);

  // w.slotId is the wire/lane-id form (`L0`, `L0:reviewer`, `L0:completion-
  // Reviewer`, or null); state.overrides (and isOverridden) are keyed on the
  // stable slot-uid form instead (see isOverridden's own comment above).
  // Translate each warning's slotId the same way renderWarningBadges does
  // before checking "kept" status, so a kept override actually subtracts
  // from the announced count instead of never matching.
  const total = warnings.filter((w) => {
    if (w.teamId) {
      return !isOverridden(`team:${w.teamId}`, w.code);
    }
    const overrideSlotUid = stableSlotUidForWireSlotId(layout, w.slotId);
    return overrideSlotUid === undefined || !isOverridden(overrideSlotUid, w.code);
  }).length;
  if (total > 0) announce(`${total} warning${total === 1 ? '' : 's'} in the current layout`);
  return layout;
}

function renderAll() {
  renderTray();
  const layout = renderBoard();
  let warnings = [];
  try {
    warnings = checkLayout(layout, state.status) || [];
  } catch {}
  renderTeamsStrip(layout, warnings);
  renderPreview();
  if (chartInstance && typeof chartInstance.update === 'function') {
    try {
      chartInstance.update(toApiLayout(layout));
    } catch {}
  }
  return layout;
}

export { renderAll };
