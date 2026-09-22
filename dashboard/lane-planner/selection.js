// @ts-check
/**
 * Lane Planner selection: which model card and which slot are currently
 * selected, and the tap-to-assign path that pairs them. Moved verbatim from
 * board.js by the board.js split (docs/PLAN-2026-09-BOARD-JS-SPLIT.md),
 * Section 1. assignToSlot comes from assign.js, which sits below the cycle;
 * renderAll and renderTray come from board.js, which imports this module
 * back, so this module is inside the plan's allowed cycle and must not read
 * a board.js binding while it loads, only inside a function.
 */
import { state } from './state.js';
import { assignToSlot } from './assign.js';
import { renderAll } from './board.js';
import { renderTray } from './tray.js';

// ---------------------------------------------------------------------
// Drag / drop / tap-to-assign wiring
// ---------------------------------------------------------------------

function clearSelection() {
  state.selectedCardId = null;
  state.selectedSlotUid = null;
  document.querySelectorAll('[aria-selected="true"].lp-card').forEach((c) => c.setAttribute('aria-selected', 'false'));
  document.querySelectorAll('.lp-slot[data-selected="true"]').forEach((s) => s.setAttribute('data-selected', 'false'));
}

function selectCard(modelId) {
  if (state.selectedSlotUid) {
    assignToSlot(state.selectedSlotUid, modelId);
    clearSelection();
    renderAll();
    return;
  }
  state.selectedCardId = state.selectedCardId === modelId ? null : modelId;
  renderTray();
}

function selectSlot(uid) {
  if (state.selectedCardId) {
    assignToSlot(uid, state.selectedCardId);
    clearSelection();
    renderAll();
    return;
  }
  state.selectedSlotUid = state.selectedSlotUid === uid ? null : uid;
  renderAll();
}

export { clearSelection, selectCard, selectSlot };
