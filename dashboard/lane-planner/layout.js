// @ts-check
/**
 * Lane Planner layout assembly: turns the board's state into the Layout
 * JSON schema v1 the preview, save and write paths use. Moved verbatim from
 * app.js by the app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
 */
import { ROLES } from './catalog.js';
import * as generatorMod from './generator.js';
import { makeTeam } from './teams.js';
import { defaultIntegrationTeamId, defaultTeamId, runtimeLabelForModelId, state } from './state.js';
import { resolveOverrideSlotId } from './warnings.js';

// ---------------------------------------------------------------------
// Layout assembly (matches the Layout JSON schema v1 from the settled
// interfaces section)
// ---------------------------------------------------------------------

/** Attaches a filled slot's optional Fallback (model + effort) and
 * Agents (free text) fields onto a lane object being built, leaving
 * both keys entirely absent when the slot carries no fallback and no
 * non-blank agents note (per the settled interfaces: "leave them absent
 * when empty"), rather than writing `null` or `""` placeholders. Shared
 * by every lane push site in both buildLanesForNewMode and
 * buildLanesForUpdateMode so a filled critic, writer, or researcher
 * slot always serializes these two fields the same way regardless of
 * write mode. Mutates and returns `lane` for a compact call site. */
/** Finding H1 (round 4 completion review): whether an imported lane's
 * stashed reviewer (model + effort) still matches the reviewer the lane
 * object carries right now. `lane.reviewer` is a writer/researcher
 * lane's own independent reviewer; `lane.completionReviewer` is the
 * integration lane's controller-side reviewer (reviewTierFor and
 * independentLineFor in generator.js both prefer completionReviewer
 * over reviewer the same way, so this checks completionReviewer first
 * too). A lane with neither field set compares null to null and counts
 * as unchanged, which is what an unedited critic lane (no reviewer
 * concept at all) needs. */
function reviewerUnchangedFrom(imported, lane) {
  const current = (lane.completionReviewer && lane.completionReviewer.modelId)
    ? lane.completionReviewer
    : (lane.reviewer && lane.reviewer.modelId ? lane.reviewer : null);
  const currentModelId = current ? current.modelId : null;
  const currentEffort = current ? (current.effort || null) : null;
  return imported.reviewerModelId === currentModelId && imported.reviewerEffort === currentEffort;
}

/** Wave 2 round 5 finding H-B: an edit to a writer lane's own reviewer (or
 * the integration lane's completion reviewer) must never rewrite the
 * imported line's controller half - that text is Decision 2 locked, hand
 * written wording (a named reviewer, a "read-only on landing" qualifier,
 * a "completion review" clause) that neither controllerLineFor nor
 * independentLineFor in generator.js can reconstruct - and it must never
 * turn an authored "independent=none" into an invented independent
 * reviewer just because the slot's own (possibly still-default) reviewer
 * effort or model was touched. Splitting on the literal "; independent="
 * marker keeps the controller segment, including its own prefix and any
 * qualifier text, byte identical; only the independent segment is ever
 * replaced, and only when the import actually named a real independent
 * reviewer (not "none") and that reviewer has since changed - matching
 * the manual's Import paragraph: an unedited lane, or one whose import
 * never named an independent reviewer at all, patches back exactly as
 * imported. Returns the resolved line to use, or null when there is
 * nothing to keep (no imported line, or a changed reviewer on a line
 * with no recognizable "; independent=" marker to preserve a controller
 * half from) - the caller then leaves setupBlockLines' own fresh
 * controller+independent computation in place, same as before this fix.
 *
 * Wave 2 round 6 finding H1: the rule above is right for an ordinary
 * writer lane, but wrong for the integration lane whenever its
 * completion reviewer is named in the *controller* half. parsePlanLanes
 * reads the completion reviewer back out of the controller half only
 * when it carries the "completion review" wording
 * (extractReviewerModel(ctrlText) in generator.js), so an edit to the
 * integration lane's completion reviewer is an edit to that half only
 * in that case - the independent half then names a wholly separate,
 * independently authored reviewer (e.g. a Codex reviewer agreed
 * alongside the controller's own completion review) that the edit must
 * leave byte identical. controllerSegmentWithReviewer (generator.js)
 * replaces just the old reviewer's runtime/model/effort text inside the
 * controller half in that case, preserving its "controller=" lead-in
 * and any trailing hand written wording, while the independent half is
 * left exactly as imported.
 *
 * Wave 2 round 7 finding H1: the round 6 fix above went too far and
 * took the controller branch for *every* integration lane, regardless
 * of which half its file actually named the completion reviewer in. A
 * freshly generated plan's integration lane (renderNewPlan/
 * controllerLineFor in generator.js) puts the coordinator's own
 * "reads the diff on landing" text in the controller half and the
 * completion reviewer in the independent half - no "completion review"
 * wording anywhere in the controller segment - so re-importing that
 * plan and editing the completion reviewer took the controller branch
 * anyway, destroying the coordinator's hand-off sentence while leaving
 * the independent half (the actual completion reviewer text) untouched.
 * The same wrong branch also fired for a writer lane whose controller
 * half happened to contain the words "completion review" (the round 6
 * `|| /completion review/i.test(controllerSegment)` fallback), even
 * though a writer lane has no `lane.completionReviewer` to render,
 * dropping the edit with zero hunks.
 *
 * The fix asks the identical question parsePlanLanes itself asks
 * (`controllerCarriesCompletionReview`, generator.js, shared by both
 * sides so they can never disagree) and, since that alone would still
 * treat unrelated "completion review" wording in a controller segment
 * as authoritative, confirms the segment also names the model this
 * lane's completion reviewer currently resolves to
 * (`imported.reviewerModelId`, stashed from `state.integration.
 * completionReviewer` at import time - see importedSetupFieldsFrom)
 * before trusting it. Only the integration lane can take this branch at
 * all: a writer lane has no completion reviewer concept, so it always
 * falls through to the independent-half rule below, which is exactly
 * where its own reviewer (`lane.reviewer`) belongs.
 */
function mergedReviewersLine(imported, lane) {
  const line = imported.reviewersLine;
  if (!line) return null;
  // Wave 2 round 8 finding H1: once import found the controller half's
  // completion reviewer text unresolvable, the whole line is pinned to
  // the plan's own verbatim text - the board offers no control to edit
  // it (see renderIntegrationColumn), so this is a hard backstop rather
  // than the ordinary "unchanged" comparison below: no default value is
  // ever written into either half regardless of what
  // state.integration.completionReviewer currently holds.
  if (imported.completionReviewerUnresolved) return line;
  const marker = '; independent=';
  const idx = line.indexOf(marker);
  const unchanged = reviewerUnchangedFrom(imported, lane);
  if (idx === -1) return unchanged ? line : null;
  const controllerSegment = line.slice(0, idx);
  const independentSegmentRaw = line.slice(idx + marker.length);
  // parsePlanLanes (generator.js) derives its own `ctrlText` by matching
  // `controller=([^;]+)` and trimming - i.e. the controller segment with
  // its "controller=" lead-in stripped - before ever testing it for the
  // "completion review" wording or handing it to extractReviewerModel
  // (that function strips only a runtime prefix like "Claude/", not a
  // "controller=" one, so handing it the raw segment would always fail
  // to find the model). Stripping the same lead-in here keeps this check
  // asking the identical question on the identical text.
  const ctrlText = controllerSegment.replace(/^controller=/i, '').trim();
  const controllerNamesCompletionReviewer =
    generatorMod.controllerCarriesCompletionReview(ctrlText) &&
    (() => {
      const extracted = generatorMod.extractReviewerModel(ctrlText);
      return Boolean(extracted && extracted.modelId === imported.reviewerModelId);
    })();
  const isCompletionReviewController = lane.role === ROLES.INTEGRATION && controllerNamesCompletionReviewer;

  if (isCompletionReviewController) {
    if (unchanged) return line;
    const newControllerSegment = generatorMod.controllerSegmentWithReviewer(controllerSegment, lane.completionReviewer);
    return `${newControllerSegment}${marker}${independentSegmentRaw}`;
  }

  const importedIndependentRaw = independentSegmentRaw.trim();
  const hasNamedIndependent = Boolean(importedIndependentRaw) && !/^none\b/i.test(importedIndependentRaw);
  if (!hasNamedIndependent || unchanged) return line;
  const independentSegment = generatorMod.independentLineFor(lane);
  return `${controllerSegment}${marker}${independentSegment}`;
}

function attachOptionalFields(lane, slot) {
  if (slot.assigned.fallback && slot.assigned.fallback.modelId) {
    lane.fallback = { modelId: slot.assigned.fallback.modelId, effort: slot.assigned.fallback.effort };
  }
  const agents = String(slot.assigned.agents || '').trim();
  if (agents) lane.agents = agents;
  // Finding H1 (round 3 completion review): hand the slot's own stashed
  // verbatim setup-block text back to the layout so a lane nothing has
  // touched patches back byte identical (see importedSetupFieldsFrom and
  // loadPlanIntoBoard). Worktree, Review tier, Hygiene, and Depends on
  // are independent of which model writes the lane, so they are copied
  // whenever the slot carries them, whether or not the model or effort
  // has since changed. modelText/runtime/runtimeRows encode a specific
  // label and effort on a specific runtime, so they are copied only
  // while the slot's current modelId and effort still match what was
  // imported; once either changes, leaving them off lets
  // setupBlockLines compute the Setup line and runtime rows fresh for
  // the new model instead of showing stale text next to it.
  //
  // Round 4 finding H1: Review tier stays unconditional on purpose, not
  // gated on the reviewer the way the Reviewers line below is.
  // reviewTierFor's own computed fallback (generator.js) cannot recover
  // an authored "controller + independent" tier for an ordinary writer
  // lane - it only ever derives "controller" from a bare `lane.reviewer`
  // (that tier is reserved for `lane.completionReviewer`, which only the
  // integration lane carries) - and the real wave 2 plan fixture proves
  // this is not a corner case: two lanes carry the identical kind of
  // named independent reviewer yet are hand-authored "controller" and
  // "controller + independent" respectively (see reviewTierFor's own
  // comment). Gating this field on the reviewer's model/effort would
  // silently downgrade a "controller + independent" lane to "controller"
  // the moment its reviewer's effort was tweaked on the board - trading
  // one stale-text bug for a worse, silent category change to what kind
  // of review the lane gets. The Reviewers line's own independent
  // segment, unlike the tier word, does bake in the reviewer's exact
  // model and effort text, so it is the one gated below on
  // reviewerUnchangedFrom; when the reviewer no longer matches what was
  // imported, only that line is dropped, letting setupBlockLines' own
  // fallback formula (controllerLineFor + independentLineFor) recompute
  // it fresh from the lane's current reviewer. That drop-and-recompute
  // is generator.js's own fallback for a lane with no imported line at
  // all; when there is an imported line, mergedReviewersLine above keeps
  // the two halves separate on purpose (round 7 finding H1) - it edits
  // only whichever half of the line actually names the reviewer being
  // changed (the controller half for an integration lane whose file
  // named its completion reviewer there, the independent half for
  // everyone else, including an integration lane whose file named it
  // there instead) and leaves the other half exactly as imported.
  const imported = slot.assigned.imported;
  if (imported) {
    if (imported.worktree) lane.worktree = imported.worktree;
    if (imported.reviewTier) lane.reviewTier = imported.reviewTier;
    if (imported.hygiene) lane.hygiene = imported.hygiene;
    if (Array.isArray(imported.dependsOn)) lane.dependsOn = [...imported.dependsOn];
    const mergedLine = mergedReviewersLine(imported, lane);
    if (mergedLine) lane.reviewersLine = mergedLine;
    const modelUnchanged = imported.modelId === slot.assigned.modelId && imported.effort === slot.assigned.effort;
    if (modelUnchanged) {
      if (imported.runtime) lane.runtime = imported.runtime;
      if (imported.modelText) lane.modelText = imported.modelText;
      if (imported.runtimeRows) lane.runtimeRows = { ...imported.runtimeRows };
    } else if (imported.runtimeRows) {
      // The model or effort changed: this lane's own current runtime's
      // row must recompute fresh (setupBlockLines' own "<label> ·
      // <effort>" form) rather than show the stale text the file had
      // for the old model/effort, but every other runtime's row is
      // independent hand written routing text - a different model's
      // spill note, an availability caveat - with nothing to do with
      // this lane's own model or effort, so those still survive
      // untouched. Dropping only the current runtime's own key here
      // lets setupBlockLines' per-runtime loop fall through to its
      // fresh-generated branch for that one row while still preferring
      // the kept verbatim text for the others.
      const currentRuntime = runtimeLabelForModelId(slot.assigned.modelId);
      const otherRows = { ...imported.runtimeRows };
      delete otherRows[currentRuntime];
      if (Object.keys(otherRows).length) lane.runtimeRows = otherRows;
    }
  }
  return lane;
}

/** Finding H1: the integration lane's counterpart to attachOptionalFields.
 * The board keeps no per-role slot for the integration lane (it lives on
 * `state.integration` directly), so its own stashed verbatim setup-block
 * fields (`state.integration.imported`, set by loadPlanIntoBoard) are
 * handed back here instead, at both call sites that build its lane
 * object (buildLanesForNewMode and buildLanesForUpdateMode). Worktree
 * and the Reviewers line's own Review tier are copied whenever stashed,
 * unconditional on model, the same as an ordinary slot (see
 * attachOptionalFields' own comment on why Review tier in particular is
 * never gated on the reviewer: its computed fallback always agrees with
 * the integration lane's own real tier - "controller + independent"
 * whenever a completion reviewer is present - so there is nothing to
 * protect it from here, unlike an ordinary writer lane's `lane.reviewer`
 * branch). modelText and the runtime rows are copied only while the
 * coordinator model this lane still names matches what was imported, so
 * reassigning the coordinator model does not leave a stale Setup line
 * label next to it. Hygiene is not repeated here: it already flows
 * through `state.integration.hygiene` itself, set the same way at
 * import time.
 *
 * Round 4 finding H1: the Reviewers line itself is gated on the lane's
 * completion reviewer (model + effort, see reviewerUnchangedFrom)
 * instead - it bakes in the reviewer's exact model and effort text, so
 * reassigning the completion reviewer (the integration card's own
 * Reviewer sub-slot) drops the stale verbatim line and lets
 * setupBlockLines recompute it fresh, the same as an ordinary writer
 * slot's independent reviewer. Mutates and returns `lane`.
 */
function attachImportedIntegrationFields(lane) {
  const imported = state.integration.imported;
  if (!imported) return lane;
  if (imported.worktree) lane.worktree = imported.worktree;
  if (imported.reviewTier) lane.reviewTier = imported.reviewTier;
  const mergedLine = mergedReviewersLine(imported, lane);
  if (mergedLine) lane.reviewersLine = mergedLine;
  if (imported.modelId === lane.modelId) {
    if (imported.runtime) lane.runtime = imported.runtime;
    if (imported.modelText) lane.modelText = imported.modelText;
    if (imported.runtimeRows) lane.runtimeRows = { ...imported.runtimeRows };
  }
  return lane;
}

/** Coordinator ruling (2026-09-06 plan critique, unresolved imports): in
 * update mode only, a slot imported from a plan whose model the catalog
 * did not recognize (see loadPlanIntoBoard) still gets a lane entry - with
 * a null modelId and `unresolved: true` - so the server preserves that
 * lane's block in the file instead of the write silently deleting it
 * (generator.js is adding that preservation on its own side). New-plan
 * mode never calls this: there is no existing file whose block would
 * otherwise be lost. Returns null for a slot that is neither assigned nor
 * unresolved (an ordinary blank slot), which the caller skips. */
function unresolvedLaneFor(role, slot, idFor) {
  if (slot.assigned || !slot.unresolved) return null;
  const title = slot.title || '';
  return {
    id: idFor(title),
    role,
    title,
    modelId: null,
    unresolved: true,
    dependsOn: [],
    _slotUid: slot.uid,
  };
}

/** New-plan mode's lane-id assignment: purely positional (critics, then
 * writers, then researchers, then integration), matching the file's own
 * lane numbering trivially since the file does not exist yet (or, in the
 * overwrite-collision case, is about to be replaced wholesale). */
function buildLanesForNewMode() {
  const lanes = [];
  let idCounter = 0;
  const nextId = () => {
    const id = `L${idCounter}`;
    idCounter += 1;
    return id;
  };

  for (const slot of state.slots.critic) {
    if (!slot.assigned) continue;
    lanes.push(attachOptionalFields({
      id: nextId(),
      teamId: slot.teamId || defaultTeamId(),
      role: 'critic',
      title: slot.assigned.title || 'Attack this plan',
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      readOnly: true,
      dependsOn: [],
      _slotUid: slot.uid,
    }, slot));
  }
  for (const slot of state.slots.writer) {
    if (!slot.assigned) continue;
    lanes.push(attachOptionalFields({
      id: nextId(),
      teamId: slot.teamId || defaultTeamId(),
      role: 'writer',
      title: slot.assigned.title || '',
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      ownedPaths: (slot.assigned.ownedPaths || '').split('\n').map((s) => s.trim()).filter(Boolean),
      reviewer: slot.assigned.reviewer ? { modelId: slot.assigned.reviewer.modelId, effort: slot.assigned.reviewer.effort } : null,
      dependsOn: [],
      _slotUid: slot.uid,
    }, slot));
  }
  for (const slot of state.slots.researcher) {
    if (!slot.assigned) continue;
    lanes.push(attachOptionalFields({
      id: nextId(),
      teamId: slot.teamId || defaultTeamId(),
      role: 'researcher',
      title: slot.assigned.title || '',
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      readOnly: true,
      dependsOn: [],
      _slotUid: slot.uid,
    }, slot));
  }

  const integrationId = nextId();
  const dependsOn = lanes.map((l) => l.id);
  lanes.push(attachImportedIntegrationFields({
    id: integrationId,
    teamId: state.integration.teamId || defaultIntegrationTeamId(),
    role: 'integration',
    title: 'Integration',
    modelId: state.coordinatorModelId,
    completionReviewer: { modelId: state.integration.completionReviewer.modelId, effort: state.integration.completionReviewer.effort },
    hygiene: state.integration.hygiene,
    dependsOn,
    _slotUid: 'integration',
  }));
  return lanes;
}

/** Parses the numeric part out of a lane id shaped `L<number>`. Returns null
 * for anything else, so an unrecognized id shape never poisons the "lowest
 * unused id greater than any file id" computation below with NaN. */
function laneIdNumber(id) {
  const m = /^L(\d+)$/.exec(String(id || ''));
  return m ? parseInt(m[1], 10) : null;
}

/** Update mode's lane-id assignment. A board slot whose title exactly
 * matches (case-sensitive, trimmed) a lane title already in the selected
 * file keeps that file lane's id, so the write API updates the section that
 * actually corresponds to it instead of whatever section happens to sit at
 * the same position. The integration slot specifically takes the file's
 * lane titled "Integration" when one exists. Any slot that does not match
 * anything in the file (a brand-new lane, or a role mix that no longer
 * lines up with what is on disk) gets the lowest id number greater than
 * every id already used in the file - never a number that is merely free
 * because that particular file lane went unmatched, since that number still
 * names a real section in the file and reusing it is exactly the collision
 * this fixes (see the work order's "### Lane 2: Integration" example). */
function buildLanesForUpdateMode() {
  const fileLanes = Array.isArray(state.existingPlanLanes) ? state.existingPlanLanes : [];
  const integrationFileLane = fileLanes.find((fl) => String(fl.title || '').trim() === 'Integration') || null;

  // Titles map to a file id for every non-Integration file lane; Integration
  // is reserved for the dedicated integration-slot match below so an
  // ordinary writer/researcher/critic slot can never absorb it by title.
  const titleToFileId = new Map();
  for (const fl of fileLanes) {
    if (fl === integrationFileLane) continue;
    const title = String(fl.title || '').trim();
    if (!titleToFileId.has(title)) titleToFileId.set(title, fl.id);
  }

  const usedIds = new Set();
  const fileIdNums = fileLanes.map((fl) => laneIdNumber(fl.id)).filter((n) => n !== null);
  let nextNewNum = (fileIdNums.length ? Math.max(...fileIdNums) : -1) + 1;
  function allocateNewId() {
    let id = `L${nextNewNum}`;
    while (usedIds.has(id)) {
      nextNewNum += 1;
      id = `L${nextNewNum}`;
    }
    nextNewNum += 1;
    usedIds.add(id);
    return id;
  }
  function idFor(title) {
    const trimmed = String(title || '').trim();
    const fileId = titleToFileId.get(trimmed);
    if (fileId !== undefined && !usedIds.has(fileId)) {
      usedIds.add(fileId);
      return fileId;
    }
    return allocateNewId();
  }

  const lanes = [];
  for (const slot of state.slots.critic) {
    if (!slot.assigned) {
      const unresolvedLane = unresolvedLaneFor('critic', slot, idFor);
      if (unresolvedLane) lanes.push(unresolvedLane);
      continue;
    }
    const title = slot.assigned.title || 'Attack this plan';
    lanes.push(attachOptionalFields({
      id: idFor(title),
      teamId: slot.teamId || defaultTeamId(),
      role: 'critic',
      title,
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      readOnly: true,
      dependsOn: [],
      _slotUid: slot.uid,
    }, slot));
  }
  for (const slot of state.slots.writer) {
    if (!slot.assigned) {
      const unresolvedLane = unresolvedLaneFor('writer', slot, idFor);
      if (unresolvedLane) lanes.push(unresolvedLane);
      continue;
    }
    const title = slot.assigned.title || '';
    lanes.push(attachOptionalFields({
      id: idFor(title),
      teamId: slot.teamId || defaultTeamId(),
      role: 'writer',
      title,
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      ownedPaths: (slot.assigned.ownedPaths || '').split('\n').map((s) => s.trim()).filter(Boolean),
      reviewer: slot.assigned.reviewer ? { modelId: slot.assigned.reviewer.modelId, effort: slot.assigned.reviewer.effort } : null,
      dependsOn: [],
      _slotUid: slot.uid,
    }, slot));
  }
  for (const slot of state.slots.researcher) {
    if (!slot.assigned) {
      const unresolvedLane = unresolvedLaneFor('researcher', slot, idFor);
      if (unresolvedLane) lanes.push(unresolvedLane);
      continue;
    }
    const title = slot.assigned.title || '';
    lanes.push(attachOptionalFields({
      id: idFor(title),
      teamId: slot.teamId || defaultTeamId(),
      role: 'researcher',
      title,
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      readOnly: true,
      dependsOn: [],
      _slotUid: slot.uid,
    }, slot));
  }

  let integrationId;
  if (integrationFileLane && !usedIds.has(integrationFileLane.id)) {
    integrationId = integrationFileLane.id;
    usedIds.add(integrationId);
  } else {
    integrationId = allocateNewId();
  }
  const dependsOn = lanes.map((l) => l.id);
  lanes.push(attachImportedIntegrationFields({
    id: integrationId,
    teamId: state.integration.teamId || defaultIntegrationTeamId(),
    role: 'integration',
    title: 'Integration',
    modelId: state.coordinatorModelId,
    completionReviewer: { modelId: state.integration.completionReviewer.modelId, effort: state.integration.completionReviewer.effort },
    hygiene: state.integration.hygiene,
    dependsOn,
    _slotUid: 'integration',
  }));
  return lanes;
}

function buildLayout() {
  const lanes = state.mode === 'update' ? buildLanesForUpdateMode() : buildLanesForNewMode();

  const layoutSoFar = { lanes };
  // Overrides are kept internally on a stable slot uid (see isOverridden
  // above); translate to the lane-id form the wire Layout JSON uses only
  // here, against this build's own lane numbering. An override whose slot
  // no longer exists (removed since it was kept) is dropped rather than
  // written out as a dangling reference.
  const overrides = state.overrides
    .map((o) => {
      if (o.teamId) {
        const teamExists = (state.teams || []).some((t) => t.id === o.teamId);
        return teamExists ? { slotId: `team:${o.teamId}`, teamId: o.teamId, code: o.code, message: o.message, keptAt: o.keptAt } : null;
      }
      return { slotId: resolveOverrideSlotId(layoutSoFar, o.slotUid), code: o.code, message: o.message, keptAt: o.keptAt };
    })
    .filter((o) => o !== null && (o.slotId !== undefined || o.teamId !== undefined));

  const teams = (state.teams && state.teams.length > 0 ? state.teams : [
    makeTeam({ id: 'all-lanes', name: 'All lanes' }),
    makeTeam({ id: 'integration', name: 'Integration' }),
  ]).map((t) => {
    const members = lanes.filter((l) => l.teamId === t.id).map((l) => l.id);
    return {
      ...t,
      members,
    };
  });

  const allTeamMemberIds = new Set();
  for (const t of teams) {
    for (const m of t.members) allTeamMemberIds.add(m);
  }
  for (const lane of lanes) {
    if (!allTeamMemberIds.has(lane.id)) {
      lane.teamId = teams[0].id;
      teams[0].members.push(lane.id);
      allTeamMemberIds.add(lane.id);
    }
  }

  return {
    schemaVersion: 2,
    title: state.title,
    planId: state.planId,
    targetDocsDir: state.targetDocsDir,
    mode: state.mode,
    existingPlanPath: state.existingPlanPath,
    runner: state.runner,
    coordinator: { modelId: state.coordinatorModelId },
    teams,
    lanes,
    overrides,
  };
}

/** Strips this app's own bookkeeping (_slotUid, used only to map a warning
 * or a click back to the slot that produced it) before a layout crosses the
 * wire to generator.js or the Write API. The wire format is exactly the
 * Layout JSON schema (version 1) from the plan's Settled interfaces section:
 * schemaVersion, title, planId, targetDocsDir, mode, existingPlanPath,
 * runner, coordinator, lanes, overrides. Nothing else - in particular,
 * `emptySlots` (see buildLayoutForSave, F1) is a saved-layout-only field
 * and is dropped here unconditionally, even though buildLayout() itself
 * never sets it, as defense in depth against a future call site handing
 * this function a saved layout by mistake: the preview and write APIs
 * must never see it. */
function toApiLayout(layout) {
  const { emptySlots, ...rest } = layout;
  void emptySlots;
  return {
    ...rest,
    lanes: rest.lanes.map(({ _slotUid, ...others }) => others),
  };
}

/** Counts a role column's unfilled slots (no model dropped onto them
 * yet). Used only by buildLayoutForSave (F1); buildLayout()'s own lanes
 * never include an empty slot; see attachOptionalFields and the lane
 * push loops above, all of which skip a slot with no `assigned`. */
function countEmptySlots(role) {
  return state.slots[role].filter((slot) => !slot.assigned).length;
}

/** Builds the layout used only for Save current as... (PUT
 * /api/lane-planner/layouts/:name), per F1 and the coordinator's
 * 2026-09-06 ruling: identical to buildLayout(), plus one additional
 * top-level `emptySlots: { critic, writer, researcher }` field counting
 * each role column's unfilled slots. This never puts a null-id or
 * null-model placeholder lane into `lanes` itself - the preview and
 * write APIs, and generator.js, only ever see real lanes with a real
 * modelId, in every write mode. Load (applySavedLayout) reads
 * `emptySlots` back to recreate that many empty slots per role after
 * placing the filled ones. toApiLayout strips `emptySlots` before any
 * layout reaches preview/write, so this function must never be used for
 * those calls - only for the Save current as... PUT body. */
function buildLayoutForSave() {
  const layout = buildLayout();
  return {
    ...layout,
    emptySlots: {
      critic: countEmptySlots('critic'),
      writer: countEmptySlots('writer'),
      researcher: countEmptySlots('researcher'),
    },
  };
}

/** Strips only this app's own bookkeeping (_slotUid) from a
 * buildLayoutForSave() result, keeping `emptySlots` intact - the wire
 * format PUT /api/lane-planner/layouts/:name actually saves and GET
 * .../:name returns back. Never use this for preview/write; use
 * toApiLayout for those. */
function toSavedLayoutPayload(layout) {
  return {
    ...layout,
    lanes: layout.lanes.map(({ _slotUid, ...rest }) => rest),
  };
}

export { buildLayout, buildLayoutForSave, toApiLayout, toSavedLayoutPayload };
