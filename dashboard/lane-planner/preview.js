// @ts-check
/**
 * Lane Planner preview: the absolute plan-file and run-tree paths a layout
 * implies, and the always-visible plan markdown and kickoff preview below
 * the board. Moved verbatim from board.js by the board.js split
 * (docs/PLAN-2026-09-BOARD-JS-SPLIT.md), Section 1.
 *
 * This module is inside the plan's allowed cycle, not below it (Lane 0
 * finding 1): buildLayout and toApiLayout come from layout.js, layout.js
 * imports warnings.js, warnings.js imports board.js, and board.js's
 * renderAll calls renderPreview back. That is safe because renderPreview
 * touches a layout.js binding only inside the function body, never while
 * this module loads.
 */
import * as generatorMod from './generator.js';
import { state } from './state.js';
import { buildLayout, toApiLayout } from './layout.js';

// ---------------------------------------------------------------------
// Rendering: the plan and kickoff preview
// ---------------------------------------------------------------------

/** Absolute path this layout's plan file would live at (mode "new") or does
 * live at (mode "update", where it is just existingPlanPath). Matches the
 * exact convention Lane 1's generator and Lane 3's API both use. */
function planPathFor(layout) {
  return layout.mode === 'update' && layout.existingPlanPath
    ? layout.existingPlanPath
    : `${layout.targetDocsDir}/PLAN-${layout.planId}.md`;
}

/** Absolute path of this plan's record tree. Same convention as planPathFor. */
function runTreePathFor(layout) {
  return `${layout.targetDocsDir}/runs/${layout.planId}`;
}

function renderPreview() {
  const layout = buildLayout();
  const apiLayout = toApiLayout(layout);
  const planPre = document.getElementById('plan-preview');
  const kickoffPre = document.getElementById('kickoff-preview');
  const planPreviewLabel = document.getElementById('plan-preview-label');
  if (planPreviewLabel) {
    // The always-visible preview below the board always renders a fresh
    // new-plan render, even in update-lanes mode - it has no access to the
    // selected file's real text to patch. Label it accordingly so it is
    // never mistaken for the update's actual result; the Write dialog's own
    // preview (see showPreview) shows the real diff for an update.
    planPreviewLabel.textContent = state.mode === 'update'
      ? 'New plan preview (the Write dialog shows the real diff for an update)'
      : 'Plan markdown';
  }
  if (planPre) {
    try {
      planPre.textContent = generatorMod.renderNewPlan(apiLayout);
    } catch (err) {
      planPre.textContent = `(preview unavailable: ${err && err.message ? err.message : 'generator error'})`;
    }
  }
  if (kickoffPre) {
    try {
      kickoffPre.textContent = generatorMod.renderKickoff(apiLayout, planPathFor(layout), runTreePathFor(layout));
    } catch (err) {
      kickoffPre.textContent = `(kickoff unavailable: ${err && err.message ? err.message : 'generator error'})`;
    }
  }
}

export { renderPreview };
