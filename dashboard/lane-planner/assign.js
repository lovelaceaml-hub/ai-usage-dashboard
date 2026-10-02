// @ts-check
/**
 * Lane Planner assignment: finding a slot by uid, the shared writer
 * fallback default, and assigning a model to a slot. Moved verbatim from
 * board.js by the board.js split (docs/PLAN-2026-09-BOARD-JS-SPLIT.md),
 * Section 1. Imports only catalog.js, util.js and state.js, none of which
 * import back into the plan's allowed cycle, so this module loads below it.
 */
import { DEFAULTS, findModel } from './catalog.js';
import { announce } from './util.js';
import { defaultEffortFor, modelById, state } from './state.js';

// ---------------------------------------------------------------------
// Slot lookup, fallback and assignment
// ---------------------------------------------------------------------

function findSlot(uid) {
  for (const role of ['critic', 'writer', 'researcher']) {
    const found = state.slots[role].find((s) => s.uid === uid);
    if (found) return { slot: found, role };
  }
  return null;
}

/** Low finding (2026-09-06 completion review): a preset's writer fallback
 * never reaches a slot, because a preset's writer lanes start out empty
 * (modelId: null; see catalog.js PRESETS) and the fallback the preset
 * speced for them has nowhere to land until a real model gets dropped
 * onto the slot later - at which point assignToSlot was building a brand
 * new `assigned` object with no memory of the preset's intent. Rather
 * than plumb that intent through, this applies the same shared default
 * (DEFAULTS.writerFallback from catalog.js) at assignment time instead:
 * a writer slot that carries no fallback of its own yet picks up the
 * default the moment a model is assigned, unless that default names the
 * very model just assigned (a model is never its own fallback, so it is
 * left empty in that one case). A non-writer slot, or a slot that already
 * carries a fallback (carried forward untouched, same as every other
 * independent per-slot choice), is untouched. Pure function of the three
 * pieces of state that decide it, so it is directly unit testable. */
function defaultFallbackFor(role, modelId, prevFallback) {
  if (prevFallback) return { modelId: prevFallback.modelId, effort: prevFallback.effort };
  if (role !== 'writer') return null;
  const def = DEFAULTS.writerFallback;
  if (!def || !def.modelId || def.modelId === modelId || findModel(modelId)?.provider === 'claude') return null;
  return { modelId: def.modelId, effort: def.effort };
}

function assignToSlot(uid, modelId) {
  if (uid === 'integration-reviewer') {
    state.integration.completionReviewer.modelId = modelId;
    state.integration.completionReviewer.effort = defaultEffortFor(modelById(modelId));
    announce(`Completion reviewer set to ${modelById(modelId)?.label || modelId}`);
    return;
  }
  const reviewerMatch = /^(.+):reviewer$/.exec(uid);
  if (reviewerMatch) {
    const found = findSlot(reviewerMatch[1]);
    if (found && found.slot.assigned) {
      found.slot.assigned.reviewer = { modelId, effort: defaultEffortFor(modelById(modelId)) };
      announce(`Reviewer set to ${modelById(modelId)?.label || modelId}`);
    }
    return;
  }
  const found = findSlot(uid);
  if (!found) return;
  const model = modelById(modelId);
  const prev = found.slot.assigned;
  const fallback = defaultFallbackFor(found.role, modelId, prev?.fallback);
  // Reassigning a slot's model must not silently reset choices the user
  // already made on it: carry the previous effort forward when the new
  // model still offers that tier (falling back to the model's own default
  // only when it does not, or when there was no prior assignment), and
  // carry a writer's existing reviewer assignment forward untouched, since
  // the reviewer is an independent choice from which model writes the lane.
  const effort = prev && prev.effort && model && model.efforts.includes(prev.effort)
    ? prev.effort
    : defaultEffortFor(model);
  found.slot.assigned = {
    modelId,
    title: prev?.title || found.slot.title || '',
    effort,
    ownedPaths: prev?.ownedPaths || '',
    // A fallback model/effort and a free-text Agents note are independent
    // choices from which model writes the lane (same reasoning as the
    // reviewer carry-forward above): reassigning the primary model must
    // not silently discard either one. When there was no prior fallback,
    // defaultFallbackFor applies the shared writer default instead of
    // leaving it empty (see its own comment: a preset's writer fallback
    // otherwise never reaches a slot at all).
    fallback,
    agents: prev?.agents || '',
    reviewer: found.role === 'writer'
      ? (prev?.reviewer || { modelId: DEFAULTS.reviewer.modelId, effort: DEFAULTS.reviewer.effort })
      : undefined,
    // Finding H1: an imported lane's Worktree, Review tier, Hygiene,
    // Reviewers line, and Depends on text are independent of which model
    // writes the lane, so reassigning the model here must not silently
    // discard them (same reasoning as fallback/agents/reviewer above).
    // attachOptionalFields itself detects the model/effort change against
    // this carried-forward `imported.modelId`/`imported.effort` and skips
    // reusing the now-stale modelText/runtime/runtimeRows.
    imported: prev?.imported,
  };
  // A real model just landed on this slot, so it is no longer an
  // unresolved import (see loadPlanIntoBoard) - clear the flag so its
  // "model not recognized" note (renderSlot) does not linger.
  found.slot.unresolved = false;
  announce(`${model ? model.label : modelId} assigned to a ${found.role} slot`);
}

export { assignToSlot, defaultFallbackFor, findSlot };
