// @ts-check
/**
 * Lane Planner warnings: kept-warning overrides on a stable slot identity,
 * the fallback swap, warning badge rendering, and translation between the
 * stable form and the lane-id form the wire Layout JSON uses. Moved verbatim
 * from app.js by the app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
 * findSlot comes from assign.js, which sits below the cycle; renderAll comes
 * from board.js, which imports this module back, so this module is inside the
 * plan's allowed cycle and must not read a board.js binding while it loads,
 * only inside a function.
 */
import { announce, el } from './util.js';
import { defaultEffortFor, modelById, state } from './state.js';
import { findSlot } from './assign.js';
import { renderAll } from './board.js';

// ---------------------------------------------------------------------
// Warnings
// ---------------------------------------------------------------------

// Overrides are keyed on a stable slot identity (a slot's own uid, plus
// code) rather than on the lane id a warning names, because lane ids are
// positional (`L0`, `L1`, ...) and renumber whenever a slot is added or
// removed anywhere before it. `slotUid` here is one of: a slot's own
// `uid`, `${uid}:reviewer` for a writer's nested reviewer sub-slot,
// `'integration'` for the integration lane itself, `'integration:completionReviewer'`
// for its nested completion-reviewer sub-slot, or `null` for a layout wide
// finding (`missing-critic`) that names no single slot. This stable form is
// translated to the lane-id form the wire Layout JSON uses only inside
// buildLayout(), right before it leaves this module (see resolveOverrideSlotId).
function isOverridden(slotUid, code) {
  return state.overrides.some((o) => (o.slotUid === slotUid || (o.teamId && slotUid === `team:${o.teamId}`)) && o.code === code);
}

function keepWarning(slotUid, code, message, teamId) {
  if (isOverridden(slotUid, code)) return;
  state.overrides.push({ slotUid, teamId: teamId || null, code, message, keptAt: new Date().toISOString() });
  announce(`Warning kept: ${message}`);
  renderAll();
}

function warningsForSlot(warnings, slotId) {
  return warnings.filter((w) => w.slotId === slotId);
}

/** Coordinator ruling (2026-09-06 plan critique): a fallback swap is a
 * replace, not a round trip - the slot takes the fallback's model and
 * effort, and the fallback field itself clears (not swapped back to the
 * model just replaced). A fresh warning on the swapped-in model therefore
 * renders as an ordinary warning with only Keep anyway (see
 * renderWarningBadges, whose "Use fallback" button only appears when the
 * slot still carries a fallback), and nothing here touches
 * state.overrides - the swap resolves the warning organically rather than
 * recording it as kept. */
export function swapSlotWithFallback(slotUid) {
  const found = findSlot(slotUid);
  if (!found || !found.slot || !found.slot.assigned || !found.slot.assigned.fallback) return false;
  const assigned = found.slot.assigned;
  const fallback = assigned.fallback;
  if (!fallback.modelId) return false;

  assigned.modelId = fallback.modelId;
  assigned.effort = fallback.effort || defaultEffortFor(modelById(fallback.modelId));
  assigned.fallback = null;

  announce(`Swapped to fallback ${modelById(assigned.modelId)?.label || assigned.modelId}`);
  renderAll();
  return true;
}

/** Renders the warnings rules.js produced for `warningSlotId` (the current,
 * possibly-renumbered lane id form) but tracks "kept" state and the Keep
 * anyway button against `overrideSlotUid` (the stable slot identity), so a
 * kept warning survives lane renumbering. */
function renderWarningBadges(container, warnings, warningSlotId, overrideSlotUid) {
  const mine = warningsForSlot(warnings, warningSlotId);
  const slotInfo = overrideSlotUid ? findSlot(overrideSlotUid) : null;
  const slot = slotInfo ? slotInfo.slot : null;
  for (const w of mine) {
    const kept = isOverridden(overrideSlotUid, w.code);
    const badge = el('div', { class: `lp-warning${kept ? ' lp-warning--kept' : ''}`, role: 'note' }, [
      el('span', { text: w.message }),
    ]);
    if (!kept) {
      if ((w.code === 'pool-full' || w.code === 'pool-unknown') && slot?.assigned?.fallback?.modelId) {
        badge.appendChild(el('button', {
          type: 'button',
          'data-focus-key': `fallback-swap:${overrideSlotUid}:${w.code}`,
          text: 'Use fallback',
          onclick: () => swapSlotWithFallback(overrideSlotUid),
        }));
      }
      badge.appendChild(el('button', {
        type: 'button',
        'data-focus-key': `keep:${overrideSlotUid}:${w.code}`,
        text: 'Keep anyway',
        onclick: () => keepWarning(overrideSlotUid, w.code, w.message),
      }));
    } else {
      badge.appendChild(el('span', { text: '(kept)' }));
    }
    container.appendChild(badge);
  }
}

/** Finds the lane in an already-built layout (lanes still carry `_slotUid`)
 * whose role is `integration`. There is always exactly one, but a layout
 * under construction might not have it yet. */
function integrationLaneOf(layout) {
  return layout.lanes.find((l) => l.role === 'integration') || null;
}

/** Translates one stable override key (see isOverridden above) into the
 * lane-id form the wire Layout JSON's `overrides[].slotId` uses, against a
 * specific built layout's current numbering. Returns `undefined` when the
 * slot the override belonged to no longer exists (its slot was removed),
 * so the caller can drop it rather than write a dangling reference. */
function resolveOverrideSlotId(layout, slotUid) {
  if (slotUid === null || slotUid === undefined) return null;
  if (slotUid === 'integration') {
    const lane = integrationLaneOf(layout);
    return lane ? lane.id : undefined;
  }
  if (slotUid === 'integration:completionReviewer') {
    const lane = integrationLaneOf(layout);
    return lane ? `${lane.id}:completionReviewer` : undefined;
  }
  const reviewerMatch = /^(.+):reviewer$/.exec(slotUid);
  if (reviewerMatch) {
    const lane = layout.lanes.find((l) => l._slotUid === reviewerMatch[1]);
    return lane ? `${lane.id}:reviewer` : undefined;
  }
  const lane = layout.lanes.find((l) => l._slotUid === slotUid);
  return lane ? lane.id : undefined;
}

/** Translates one wire-form slot identity (a warning's own `w.slotId`, or a
 * saved layout's override `o.slotId`: a lane id like `L0`, `L0:reviewer`,
 * `L0:completionReviewer`, or `null` for a layout-wide finding) into the
 * stable slotUid form `isOverridden`/`state.overrides` key on, against a
 * specific built layout's current lane numbering. This is the exact pairing
 * every renderWarningBadges call site already relies on (warningSlotId vs.
 * overrideSlotUid) - kept here as one shared function so the live-region
 * warning count (see renderBoard) and a loaded layout's overrides (see
 * translateWireOverridesToStable) can never drift from what renders on
 * screen. Returns `undefined` when the lane id does not resolve against this
 * layout (e.g. a saved layout's shape no longer matches). */
function stableSlotUidForWireSlotId(layout, slotId) {
  if (slotId === null || slotId === undefined) return null;
  const reviewerMatch = /^(.+):(reviewer|completionReviewer)$/.exec(slotId);
  if (reviewerMatch) {
    const lane = layout.lanes.find((l) => l.id === reviewerMatch[1]);
    if (!lane) return undefined;
    const baseKey = lane.role === 'integration' ? 'integration' : lane._slotUid;
    const suffix = reviewerMatch[2] === 'reviewer' ? 'reviewer' : 'completionReviewer';
    return `${baseKey}:${suffix}`;
  }
  const lane = layout.lanes.find((l) => l.id === slotId);
  if (!lane) return undefined;
  return lane.role === 'integration' ? 'integration' : lane._slotUid;
}

/** Reverse direction of the same mapping: given a freshly built layout and
 * the wire-format overrides loaded from a saved layout (slotId keyed against
 * that layout's own lane numbering at save time), maps each back onto this
 * session's stable slot uids so "kept" status survives a save/load round
 * trip. An override whose lane id no longer resolves (the saved layout's
 * shape does not match what was just loaded) is dropped silently rather
 * than mis-attached to the wrong slot. */
function translateWireOverridesToStable(layout, wireOverrides) {
  const result = [];
  for (const o of (wireOverrides || [])) {
    if (o.teamId) {
      result.push({ slotUid: `team:${o.teamId}`, teamId: o.teamId, code: o.code, message: o.message, keptAt: o.keptAt });
      continue;
    }
    if (o.slotId === null || o.slotId === undefined) {
      result.push({ slotUid: null, code: o.code, message: o.message, keptAt: o.keptAt });
      continue;
    }
    const slotUid = stableSlotUidForWireSlotId(layout, o.slotId);
    if (slotUid === undefined) continue;
    result.push({ slotUid, code: o.code, message: o.message, keptAt: o.keptAt });
  }
  return result;
}

export { isOverridden, keepWarning, renderWarningBadges, resolveOverrideSlotId, stableSlotUidForWireSlotId, translateWireOverridesToStable };
