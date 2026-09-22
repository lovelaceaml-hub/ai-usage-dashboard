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
import { MODELS, DEFAULTS, PRESETS, ROLES } from './catalog.js';
import * as catalogMod from './catalog.js';
import { checkLayout, poolStateFor } from './rules.js';
import * as rulesMod from './rules.js';
import * as generatorMod from './generator.js';
import { promptDialog, confirmDialog, isDialogOpen } from './dialogs.js';
import { TEAM_DEFAULTS, makeTeam, migrateLayout, parsePlanTeams } from './teams.js';
import { PLAN_ID_HELP, announce, basenameOf, el, planIdFromPath, planIdFromPlanText, slugify, todayStamp, validatePlanId } from './util.js';
import { clearApiError, copyText, currentFocusKey, restoreFocus, showApiError } from './focus.js';
import { LAYOUT_NAME_HELP, MOCK_ENABLED, apiFetch, fetchJson, runViewFetchJson } from './api.js';
import { coordinatorModels, defaultEffortFor, defaultIntegrationTeamId, defaultTeamId, makeSlot, modelById, nonCoordinatorModels, runtimeLabelForModelId, slotRegistry, state } from './state.js';

// Names app.js exported before the split that now live in split modules
// (the app.js split keeps every export, fixed decision 3).
export { makeTeamFallback } from './teams.js';
export { resolveFocusKey } from './focus.js';
export { fetchJson, mockPlan, mockRun, runViewFetchJson } from './api.js';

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
  if (!def || !def.modelId || def.modelId === modelId) return null;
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

// ---------------------------------------------------------------------
// Rendering: model tray
// ---------------------------------------------------------------------

function renderTray() {
  const tray = document.getElementById('model-tray');
  if (!tray) return;
  const focusKey = currentFocusKey();
  tray.innerHTML = '';
  // Coordinator ruling (2026-09-06 plan critique, countdown): a fresh
  // list every render, replacing whatever the previous render left in
  // countdownNodeRefs - the nodes it named are about to be discarded
  // along with the tray's own innerHTML above, so the tick must never
  // hold onto them past this point (renderBoard restarts the tick
  // against this fresh list once the render pass finishes).
  const freshCountdownRefs = [];
  for (const model of MODELS) {
    const badge = poolBadgeInfo(model.id);
    const pressed = state.selectedCardId === model.id;
    const countdownSpan = el('span', { class: 'lp-card__pool-countdown', text: badge.countdown });
    freshCountdownRefs.push({ modelId: model.id, node: countdownSpan });
    const card = el('div', {
      class: 'lp-card',
      role: 'option',
      tabindex: '0',
      draggable: 'true',
      'data-focus-key': `card:${model.id}`,
      'aria-selected': pressed ? 'true' : 'false',
      'aria-label': `${model.label}, pool ${badge.text}${badge.countdown ? ', ' + badge.countdown : ''}${model.coordinatorOnly ? ', coordinator only' : ''}`,
      ondragstart: (ev) => {
        state.dragCardId = model.id;
        ev.dataTransfer.setData('text/plain', model.id);
        ev.dataTransfer.effectAllowed = 'copy';
        card.setAttribute('data-dragging', 'true');
      },
      ondragend: () => {
        card.removeAttribute('data-dragging');
        state.dragCardId = null;
      },
      onclick: () => selectCard(model.id),
      onkeydown: (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectCard(model.id);
        } else if (ev.key === 'Escape') {
          clearSelection();
          renderAll();
        }
      },
      onpointerdown: (ev) => {
        if (ev.pointerType !== 'touch') return;
        startTouchDrag(ev, model.id);
      },
    }, [
      el('div', { class: 'lp-card__label', text: model.label }),
      el('div', { class: 'lp-card__meta', text: `${model.runtime}${model.coordinatorOnly ? ', coordinator only' : ''}` }),
      el('div', { class: 'lp-card__pool', 'data-level': badge.level, 'data-model-id': model.id }, [
        el('span', { class: 'lp-card__pool-pct', text: badge.text }),
        countdownSpan,
      ]),
    ]);
    tray.appendChild(card);
  }
  countdownNodeRefs = freshCountdownRefs;
  restoreFocus(focusKey);
}

// Touch drag fallback: HTML5 dragstart/drop does not fire reliably on touch
// browsers, so pointer events drive a floating ghost and we resolve the drop
// target with elementFromPoint on pointerup. A plain tap (pointerdown then
// pointerup with no meaningful movement) must fall through to the card's own
// click handling (selectCard) instead of ever starting a drag, and the tray's
// horizontal scroll (touch-action: pan-x on .lp-card, see style.css) must
// keep working - the browser takes over a horizontal pan natively and sends
// this a pointercancel, which is treated exactly like an aborted drag.
const TOUCH_DRAG_THRESHOLD_PX = 8;
let touchGhost = null;
function startTouchDrag(ev, modelId) {
  const pointerId = ev.pointerId;
  const startX = ev.clientX;
  const startY = ev.clientY;
  let dragging = false;

  function moveGhost(x, y) {
    if (touchGhost) {
      touchGhost.style.left = `${x - 60}px`;
      touchGhost.style.top = `${y - 20}px`;
    }
  }

  function beginDrag(x, y) {
    dragging = true;
    const model = modelById(modelId);
    touchGhost = el('div', { class: 'lp-card', style: 'position:fixed;z-index:999;pointer-events:none;opacity:0.85;width:150px;' }, [
      el('div', { class: 'lp-card__label', text: model ? model.label : modelId }),
    ]);
    document.body.appendChild(touchGhost);
    moveGhost(x, y);
  }

  // Shared cleanup for every way this gesture can end (drop, cancel, or a
  // plain tap that never became a drag): removes every listener and any
  // ghost element, so a cancelled or completed gesture never leaves an
  // orphan .lp-card ghost attached to <body>.
  function cleanup() {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    if (touchGhost) {
      touchGhost.remove();
      touchGhost = null;
    }
  }

  function onMove(e) {
    if (e.pointerId !== pointerId) return;
    if (!dragging) {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.hypot(dx, dy) < TOUCH_DRAG_THRESHOLD_PX) return;
      beginDrag(e.clientX, e.clientY);
    }
    // Only once an actual drag has started do we take over the gesture from
    // the browser (blocking, e.g., a page scroll): a plain tap or a
    // sub-threshold wiggle never calls preventDefault, so it is free to
    // resolve as a normal tap/click or a native scroll.
    e.preventDefault();
    moveGhost(e.clientX, e.clientY);
  }

  function onUp(e) {
    if (e.pointerId !== pointerId) return;
    const wasDragging = dragging;
    let slotEl = null;
    if (wasDragging) {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      slotEl = target && target.closest ? target.closest('[data-slot-uid]') : null;
    }
    cleanup();
    if (wasDragging) {
      if (slotEl) {
        assignToSlot(slotEl.getAttribute('data-slot-uid'), modelId);
        renderAll();
      }
    }
    // else: no movement past the threshold - this was a plain tap. We never
    // called preventDefault, so the browser's own click still fires and the
    // card's existing onclick handler (selectCard) runs exactly once; doing
    // it again here would double-toggle the selection.
  }

  function onCancel(e) {
    if (e.pointerId !== pointerId) return;
    cleanup();
  }

  document.addEventListener('pointermove', onMove, { passive: false });
  document.addEventListener('pointerup', onUp, { once: true });
  document.addEventListener('pointercancel', onCancel, { once: true });
}

// ---------------------------------------------------------------------
// Rendering: a single slot (shared by writer/critic/researcher and the
// nested reviewer / completion-reviewer sub-slots)
// ---------------------------------------------------------------------

function wireDropTarget(node, uid) {
  node.setAttribute('data-slot-uid', uid);
  node.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = 'copy';
    node.setAttribute('data-dragover', 'true');
  });
  node.addEventListener('dragleave', () => node.removeAttribute('data-dragover'));
  node.addEventListener('drop', (ev) => {
    ev.preventDefault();
    // A reviewer / completion-reviewer drop zone nests inside its lane's own
    // drop zone; stop here so one drop does not also assign the outer lane.
    ev.stopPropagation();
    node.removeAttribute('data-dragover');
    const modelId = ev.dataTransfer.getData('text/plain') || state.dragCardId;
    if (modelId) {
      assignToSlot(uid, modelId);
      renderAll();
    }
  });
}

/**
 * Wave 2 round 8 finding H1: the read-only counterpart to
 * renderReviewerBlock, shown for the integration lane's completion
 * reviewer only while state.integration.completionReviewerUnresolved is
 * true - the imported plan's controller half named a completion
 * reviewer with the "completion review" wording but no catalog model
 * resolved there. Not a drop target, no effort select, no click/keydown
 * handlers: there is nothing here for assignToSlot or an effort change
 * to reach, since the plan's own raw text (rawText) is displayed as
 * plain text next to an explicit "(as written in the plan)" note rather
 * than as an editable model/effort control.
 */
function renderReadOnlyCompletionReviewerBlock(parent, rawText) {
  const displayText = rawText || '(unrecognized reviewer text)';
  const wrap = el('div', { class: 'lp-slot__reviewer' }, [
    el('div', { class: 'lp-slot__reviewer-title', text: 'Completion reviewer' }),
  ]);
  wrap.appendChild(el('div', {
    class: 'lp-slot',
    'data-filled': 'true',
    'data-readonly': 'true',
    'aria-label': `Completion reviewer, as written in the plan: ${displayText}`,
  }, [
    el('div', { class: 'lp-slot__model', text: displayText }),
    el('span', { class: 'lp-slot__readonly-note', text: '(as written in the plan)' }),
  ]));
  parent.appendChild(wrap);
}

function renderReviewerBlock(parent, uid, current, labelText, warnings, slotIdForWarnings, overrideSlotUid) {
  const wrap = el('div', { class: 'lp-slot__reviewer' }, [
    el('div', { class: 'lp-slot__reviewer-title', text: labelText }),
  ]);
  const isSelected = state.selectedSlotUid === uid;
  const inner = el('div', {
    class: 'lp-slot',
    'data-filled': current ? 'true' : 'false',
    'data-empty': current ? 'false' : 'true',
    'data-selected': isSelected ? 'true' : 'false',
    'data-focus-key': `slot:${uid}`,
    tabindex: '0',
    role: 'group',
    'aria-label': current ? `${labelText}: ${modelById(current.modelId)?.label || current.modelId}, press Enter to reassign` : `Empty ${labelText.toLowerCase()} drop zone, press Enter to select then choose a card`,
    // This slot nests inside a writer/integration slot that has its own
    // click handler; stop propagation so a tap here does not also re-select
    // the outer lane slot underneath it.
    onclick: (ev) => { ev.stopPropagation(); selectSlot(uid); },
    onkeydown: (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        selectSlot(uid);
      } else if (ev.key === 'Escape') {
        ev.stopPropagation();
        clearSelection();
        renderAll();
      }
    },
  }, []);
  wireDropTarget(inner, uid);
  if (current) {
    const model = modelById(current.modelId);
    inner.appendChild(el('div', { class: 'lp-slot__model', text: model ? model.label : current.modelId }));
    const effortSelect = el('select', {
      'aria-label': `${labelText} effort`,
      'data-focus-key': `slot-effort:${uid}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => { current.effort = ev.target.value; renderAll(); },
    }, (model ? model.efforts : ['high']).map((eff) => el('option', { value: eff, selected: eff === current.effort ? true : undefined, text: eff })));
    inner.appendChild(effortSelect);
  } else {
    inner.appendChild(el('span', { text: 'Drop a card here' }));
  }
  wrap.appendChild(inner);
  if (slotIdForWarnings !== null) renderWarningBadges(wrap, warnings, slotIdForWarnings, overrideSlotUid);
  parent.appendChild(wrap);
}

/** Pure predicate behind F5: whether a writer slot's Owned paths field
 * should be disabled because, in update mode, its own lane title
 * already names a lane in the selected existing file (other than
 * Integration, which is never a writer slot's own title). Editing the
 * field in that case would have no effect: renderLanesPatch
 * (generator.js) only ever rewrites a matched lane's setup block, never
 * touches its allowlist block, so the file's existing allowlist is
 * preserved regardless of what this field holds. Kept dependency free
 * (no DOM, no module state) so it is directly unit testable as a pure
 * function of its three inputs. */
export function ownedPathsDisabledFor(mode, existingPlanLanes, slotTitle) {
  if (mode !== 'update') return false;
  const trimmedTitle = String(slotTitle || '').trim();
  if (!trimmedTitle) return false;
  return (existingPlanLanes || []).some((fileLane) => {
    const fileTitle = String(fileLane && fileLane.title || '').trim();
    return fileTitle !== '' && fileTitle === trimmedTitle && fileTitle !== 'Integration';
  });
}

/** Pure decision behind the status line shown after a write completes,
 * given the write API's response body. A non-zero (or missing)
 * scriptExitCode means the plan file itself was written successfully but
 * the record tree script failed after it, which is not "Written." success
 * and outranks everything else. Otherwise a non-empty scriptWarnings or a
 * non-empty ordersSkipped both count as "with warnings": an order left
 * untouched (its marker line was removed to protect a hand edit) is
 * exactly the kind of thing this status branch exists to surface, the same
 * as a warning from the record tree script. Kept dependency free (no DOM,
 * no module state) so it is directly unit testable as a pure function of
 * its one input. */
export function writeStatusFor(data) {
  const scriptExitCode = data && data.scriptExitCode;
  const scriptFailed = scriptExitCode !== 0;
  if (scriptFailed) {
    const exitLabel = typeof scriptExitCode === 'number' ? scriptExitCode : 'unknown';
    return {
      text: `The plan file was written, but the record tree script failed (exit ${exitLabel}). Review the script output below.`,
      tone: 'error',
    };
  }
  const warnings = (data && data.scriptWarnings) || [];
  const ordersSkipped = (data && data.ordersSkipped) || [];
  if (warnings.length || ordersSkipped.length) {
    return { text: 'Written, with warnings. Review them below.', tone: 'error' };
  }
  return { text: 'Written.', tone: 'ok' };
}

function renderSlot(slot, role, warnings, laneId) {
  const isSelected = state.selectedSlotUid === slot.uid;
  const container = el('div', {
    class: 'lp-slot',
    'data-empty': slot.assigned ? 'false' : 'true',
    'data-filled': slot.assigned ? 'true' : 'false',
    'data-selected': isSelected ? 'true' : 'false',
    'data-focus-key': `slot:${slot.uid}`,
    tabindex: '0',
    role: 'group',
    'aria-label': slot.assigned
      ? `${role} slot, ${modelById(slot.assigned.modelId)?.label || slot.assigned.modelId}, press Enter to select`
      : `Empty ${role} slot, press Enter to select then choose a card, or drop a card here`,
    onclick: (ev) => {
      // Defense in depth: the nested reviewer sub-slot stops its own click
      // from bubbling here, but also ignore anything that lands inside it
      // (or a form control) so a tap there never re-targets this outer slot.
      if (ev.target.closest('button, select, input, textarea, .lp-slot__reviewer')) return;
      selectSlot(slot.uid);
    },
    onkeydown: (ev) => {
      if (ev.target !== container) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectSlot(slot.uid);
      } else if (ev.key === 'Escape') {
        clearSelection();
        renderAll();
      }
    },
  }, []);
  wireDropTarget(container, slot.uid);

  if (!slot.assigned) {
    const label = slot.title ? `Empty ${role} slot (${slot.title})` : `Empty ${role} slot`;
    container.appendChild(el('span', { text: label }));
    if (slot.unresolved) {
      // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
      // a visible note, not just the empty-slot label, so it is obvious
      // this slot came from an import whose model the catalog did not
      // recognize rather than one the user simply has not filled in yet.
      container.appendChild(el('span', { class: 'lp-slot__unresolved-note', role: 'note', text: 'Model not recognized - drop a card here to assign one.' }));
    }
    slotRegistry.set(slot.uid, container);
    return container;
  }

  const model = modelById(slot.assigned.modelId);
  const head = el('div', { class: 'lp-slot__head' }, [
    el('span', { class: 'lp-slot__model', text: model ? model.label : slot.assigned.modelId }),
    el('button', {
      type: 'button',
      class: 'lp-slot__remove',
      'data-focus-key': `slot-remove:${slot.uid}`,
      'aria-label': `Remove model from this ${role} slot`,
      onclick: (ev) => { ev.stopPropagation(); slot.assigned = null; renderAll(); },
      text: '×',
    }),
  ]);
  container.appendChild(head);

  // Populated by the Owned paths field below (writer role only) so the
  // Lane title field's own oninput handler, which deliberately patches
  // the DOM in place rather than calling renderAll() (see its own
  // comment), can also keep F5's disabled state and hint in sync live as
  // the title is typed - without either of them a title that comes to
  // exactly match an existing file lane would only disable the field on
  // some later, unrelated full re-render.
  let pathsTextareaEl = null;
  let pathsHintEl = null;

  if (role === 'writer' || role === 'researcher') {
    const titleErrorId = `slot-title-error:${slot.uid}`;
    const titleEmpty = !String(slot.assigned.title || '').trim();
    const titleField = el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Lane title' }),
      el('input', {
        type: 'text',
        value: slot.assigned.title || '',
        placeholder: role === 'writer' ? 'e.g. The page' : 'e.g. Research spike',
        'aria-label': 'Lane title',
        'aria-invalid': titleEmpty ? 'true' : 'false',
        'aria-describedby': titleErrorId,
        'data-focus-key': `slot-title:${slot.uid}`,
        onclick: (ev) => ev.stopPropagation(),
        oninput: (ev) => {
          slot.assigned.title = ev.target.value;
          // Update the inline error in place rather than a full re-render:
          // renderAll() would recreate this input and drop the caret
          // position mid-keystroke (restoreFocus only re-focuses the
          // element, it cannot restore a text cursor's offset).
          const input = /** @type {HTMLInputElement} */ (ev.target);
          const isEmpty = !String(slot.assigned.title || '').trim();
          input.setAttribute('aria-invalid', isEmpty ? 'true' : 'false');
          const errorEl = document.getElementById(titleErrorId);
          if (errorEl) errorEl.toggleAttribute('hidden', !isEmpty);
          if (pathsTextareaEl) {
            const disablePaths = ownedPathsDisabledFor(state.mode, state.existingPlanLanes, slot.assigned.title);
            pathsTextareaEl.toggleAttribute('disabled', disablePaths);
            if (pathsHintEl) pathsHintEl.toggleAttribute('hidden', !disablePaths);
          }
          renderPreview();
        },
      }),
      el('p', { class: 'lp-field__error', id: titleErrorId, hidden: titleEmpty ? undefined : true, text: 'Lane title is required.' }),
    ]);
    container.appendChild(titleField);
  }

  if (role === 'writer') {
    const disablePaths = ownedPathsDisabledFor(state.mode, state.existingPlanLanes, slot.assigned.title);
    pathsTextareaEl = el('textarea', {
      'aria-label': 'Owned paths, one per line',
      'data-focus-key': `slot-paths:${slot.uid}`,
      disabled: disablePaths ? true : undefined,
      onclick: (ev) => ev.stopPropagation(),
      oninput: (ev) => { slot.assigned.ownedPaths = ev.target.value; renderPreview(); },
      text: slot.assigned.ownedPaths || '',
    });
    // Always rendered (like the title field's own inline error above),
    // just hidden when not applicable, so the title oninput handler
    // above can toggle it live instead of needing to insert/remove it.
    pathsHintEl = el('p', {
      class: 'lp-field__hint',
      hidden: disablePaths ? undefined : true,
      text: 'This lane already exists in the file; its allowlist block is preserved on write and this field is not sent.',
    });
    container.appendChild(el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Owned paths (one per line)' }),
      pathsTextareaEl,
      pathsHintEl,
    ]));
  }

  const effortField = el('div', { class: 'lp-slot__field' }, [
    el('label', { text: 'Effort' }),
    el('select', {
      'aria-label': 'Effort',
      'data-focus-key': `slot-effort:${slot.uid}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => { slot.assigned.effort = ev.target.value; renderAll(); },
    }, (model ? model.efforts : ['high']).map((eff) => el('option', { value: eff, selected: eff === slot.assigned.effort ? true : undefined, text: eff }))),
  ]);
  container.appendChild(effortField);

  // Fallback (model + effort) and Agents (free text): optional per-lane
  // fields on every filled writer, critic, or researcher slot (the work
  // order's item 5), carried into the layout by attachOptionalFields
  // above and left entirely absent from the wire form when empty.
  const fallbackModel = slot.assigned.fallback ? modelById(slot.assigned.fallback.modelId) : null;
  const fallbackFieldChildren = [
    el('label', { text: 'Fallback' }),
    el('select', {
      'aria-label': 'Fallback model',
      'data-focus-key': `slot-fallback-model:${slot.uid}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => {
        const val = ev.target.value;
        if (!val) {
          slot.assigned.fallback = null;
        } else {
          const chosen = modelById(val);
          const prevFallback = slot.assigned.fallback;
          const fbEffort = prevFallback && chosen && chosen.efforts.includes(prevFallback.effort)
            ? prevFallback.effort
            : defaultEffortFor(chosen);
          slot.assigned.fallback = { modelId: val, effort: fbEffort };
        }
        renderAll();
      },
    }, [
      el('option', { value: '', selected: !slot.assigned.fallback ? true : undefined, text: '(none)' }),
      ...nonCoordinatorModels().map((m) => el('option', {
        value: m.id,
        selected: slot.assigned.fallback && slot.assigned.fallback.modelId === m.id ? true : undefined,
        text: m.label,
      })),
    ]),
  ];
  if (slot.assigned.fallback) {
    fallbackFieldChildren.push(el('select', {
      'aria-label': 'Fallback effort',
      'data-focus-key': `slot-fallback-effort:${slot.uid}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => { slot.assigned.fallback.effort = ev.target.value; renderAll(); },
    }, (fallbackModel ? fallbackModel.efforts : ['high']).map((eff) => el('option', {
      value: eff,
      selected: eff === slot.assigned.fallback.effort ? true : undefined,
      text: eff,
    }))));
  }
  container.appendChild(el('div', { class: 'lp-slot__field' }, fallbackFieldChildren));

  const agentsField = el('div', { class: 'lp-slot__field' }, [
    el('label', { text: 'Agents' }),
    el('input', {
      type: 'text',
      value: slot.assigned.agents || '',
      placeholder: 'e.g. none',
      'aria-label': 'Agents',
      'data-focus-key': `slot-agents:${slot.uid}`,
      onclick: (ev) => ev.stopPropagation(),
      oninput: (ev) => { slot.assigned.agents = ev.target.value; renderPreview(); },
    }),
  ]);
  container.appendChild(agentsField);

  if (state.teams && state.teams.length > 0) {
    const currentTeamId = slot.teamId || defaultTeamId();
    const teamField = el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Team' }),
      el('select', {
        'aria-label': 'Team',
        'data-focus-key': `slot-team:${slot.uid}`,
        onclick: (ev) => ev.stopPropagation(),
        onchange: (ev) => {
          slot.teamId = ev.target.value;
          renderAll();
        },
      }, state.teams.map((t) => el('option', {
        value: t.id,
        selected: t.id === currentTeamId ? true : undefined,
        text: t.name || t.id,
      }))),
    ]);
    container.appendChild(teamField);
  }

  if (laneId !== null) renderWarningBadges(container, warnings, laneId, slot.uid);

  if (role === 'writer') {
    // The lane-level warnings for this writer (pool-full, writer-grades-self,
    // etc.) already rendered above via renderWarningBadges(container, ...);
    // pass the real warnings here (filtered to this reviewer's own slotId by
    // renderWarningBadges/warningsForSlot) so a reviewer-specific warning
    // (e.g. pool-full on the reviewer's own model) shows on the reviewer
    // block instead of nowhere.
    const reviewerWarningSlotId = laneId !== null ? `${laneId}:reviewer` : null;
    renderReviewerBlock(container, `${slot.uid}:reviewer`, slot.assigned.reviewer, 'Reviewer', warnings, reviewerWarningSlotId, `${slot.uid}:reviewer`);
  }

  slotRegistry.set(slot.uid, container);
  return container;
}

// ---------------------------------------------------------------------
// Rendering: board (columns + integration)
// ---------------------------------------------------------------------

function laneIdForSlot(layout, slotUid) {
  const lane = layout.lanes.find((l) => l._slotUid === slotUid);
  return lane ? lane.id : null;
}

/** Removes a slot from the stepper's minus button. Prefers the last empty
 * slot in the list (so a filled lane is never silently discarded just
 * because it happens to sit at the end); when every slot is filled, asks
 * with the in-page confirmDialog (dialogs.js) before discarding the
 * last one, in place of the native window.confirm. */
async function removeLastRemovableSlot(list, roleLabel) {
  if (list.length === 0) return;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (!list[i].assigned) {
      list.splice(i, 1);
      renderAll();
      return;
    }
  }
  const last = list[list.length - 1];
  const model = modelById(last.assigned.modelId);
  const label = model ? model.label : last.assigned.modelId;
  const ok = await confirmDialog({
    title: 'Remove the last slot?',
    message: `Every ${roleLabel.toLowerCase()} slot is filled. Remove the last one (${label}) and discard its assignment?`,
    confirmLabel: 'Remove',
  });
  if (!ok) return;
  list.pop();
  renderAll();
}

function renderColumn(roleKey, roleLabel, layout, warnings) {
  const list = state.slots[roleKey];
  const column = el('div', { class: 'lp-column' }, [
    el('div', { class: 'lp-column__head' }, [
      el('h2', { class: 'lp-column__title', text: roleLabel }),
      el('div', { class: 'lp-column__stepper' }, [
        el('button', {
          type: 'button',
          'aria-label': `Remove a ${roleLabel} slot`,
          'data-focus-key': `stepper-remove:${roleKey}`,
          disabled: list.length === 0,
          onclick: () => removeLastRemovableSlot(list, roleLabel),
          text: '−',
        }),
        el('span', { class: 'lp-column__count', text: String(list.length) }),
        el('button', {
          type: 'button',
          'aria-label': `Add a ${roleLabel} slot`,
          'data-focus-key': `stepper-add:${roleKey}`,
          onclick: () => { list.push(makeSlot(roleKey)); renderAll(); },
          text: '+',
        }),
      ]),
    ]),
  ]);
  for (const slot of list) {
    const laneId = slot.assigned ? laneIdForSlot(layout, slot.uid) : null;
    column.appendChild(renderSlot(slot, roleKey, warnings, laneId));
  }
  if (roleKey === 'critic') {
    renderWarningBadges(column, warnings, null, null); // missing-critic has no slotId
  }
  return column;
}

function renderIntegrationColumn(layout, warnings) {
  const integrationLane = layout.lanes[layout.lanes.length - 1];
  const coordModel = modelById(state.coordinatorModelId);
  const box = el('div', { class: 'lp-integration' }, [
    el('h2', { class: 'lp-integration__title', text: 'Integration' }),
    el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Runner' }),
      el('select', {
        'aria-label': 'Runner',
        'data-focus-key': 'integration-runner',
        onchange: (ev) => { state.runner = ev.target.value; renderAll(); },
      }, ['coordinator', 'fresh-chats'].map((r) => el('option', { value: r, selected: r === state.runner ? true : undefined, text: r }))),
    ]),
    el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Coordinator model' }),
      el('select', {
        'aria-label': 'Coordinator model',
        'data-focus-key': 'integration-coordinator',
        onchange: (ev) => { state.coordinatorModelId = ev.target.value; renderAll(); },
      }, coordinatorModels().map((m) => el('option', { value: m.id, selected: m.id === state.coordinatorModelId ? true : undefined, text: m.label }))),
    ]),
    el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Model (fixed to coordinator)' }),
      el('span', { class: 'lp-slot__model', text: coordModel ? coordModel.label : state.coordinatorModelId }),
    ]),
  ]);
  renderWarningBadges(box, warnings, integrationLane.id, 'integration');
  // Wave 2 round 8 finding H1: when the imported plan's controller half
  // named a completion reviewer using the "completion review" wording
  // but no catalog model resolved there, the board must never offer a
  // droppable/editable control for it - doing so would let an effort
  // edit or a card drop silently write a default model into the
  // Reviewers line (see mergedReviewersLine's own hard backstop for the
  // belt-and-suspenders case). Show the plan's own text read-only
  // instead.
  if (state.integration.completionReviewerUnresolved) {
    renderReadOnlyCompletionReviewerBlock(box, state.integration.completionReviewerRawText);
  } else {
    renderReviewerBlock(
      box,
      'integration-reviewer',
      state.integration.completionReviewer,
      'Completion reviewer',
      warnings,
      `${integrationLane.id}:completionReviewer`,
      'integration:completionReviewer',
    );
  }
  box.appendChild(el('div', { class: 'lp-slot__field' }, [
    el('label', { text: 'Hygiene sweep' }),
    el('input', {
      type: 'text',
      value: state.integration.hygiene,
      'aria-label': 'Hygiene sweep',
      onchange: (ev) => { state.integration.hygiene = ev.target.value; renderPreview(); },
    }),
  ]));
  if (state.teams && state.teams.length > 0) {
    const currentTeamId = state.integration.teamId || defaultIntegrationTeamId();
    box.appendChild(el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Team' }),
      el('select', {
        'aria-label': 'Integration team',
        'data-focus-key': 'integration-team',
        onchange: (ev) => {
          state.integration.teamId = ev.target.value;
          renderAll();
        },
      }, state.teams.map((t) => el('option', {
        value: t.id,
        selected: t.id === currentTeamId ? true : undefined,
        text: t.name || t.id,
      }))),
    ]));
  }
  return box;
}

export function renderTeamsStrip(layout, warnings) {
  const container = document.getElementById('teams-list');
  if (!container) return;
  const focusKey = currentFocusKey();
  container.innerHTML = '';

  const teams = (layout && layout.teams) || state.teams || [];
  const lanes = (layout && layout.lanes) || [];

  for (const team of teams) {
    const teamState = state.teams.find((candidate) => candidate.id === team.id) || team;
    const teamMemberLanes = lanes.filter((l) => l.teamId === team.id || (team.members || []).includes(l.id));
    const teamWarnings = (warnings || []).filter((w) => w.teamId === team.id);

    const nameInput = el('input', {
      type: 'text',
      value: teamState.name || '',
      'aria-label': `Team ${team.name} name`,
      'data-focus-key': `team-name:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      oninput: (ev) => {
        teamState.name = ev.target.value;
        renderPreview();
      },
      onchange: () => renderAll(),
    });

    const mandateInput = el('input', {
      type: 'text',
      value: teamState.mandate || '',
      placeholder: 'e.g. Core features',
      'aria-label': `Team ${team.name} mandate`,
      'data-focus-key': `team-mandate:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      oninput: (ev) => {
        teamState.mandate = ev.target.value;
        renderPreview();
      },
    });

    const currentReviewModel = teamState.review ? teamState.review.modelId : '';
    const reviewModelSelect = el('select', {
      'aria-label': `Team ${team.name} review model`,
      'data-focus-key': `team-review-model:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => {
        const val = ev.target.value;
        if (!val) {
          teamState.review = null;
        } else {
          const m = modelById(val);
          teamState.review = {
            modelId: val,
            effort: teamState.review && m && m.efforts.includes(teamState.review.effort) ? teamState.review.effort : defaultEffortFor(m),
          };
        }
        renderAll();
      },
    }, [
      el('option', { value: '', selected: !currentReviewModel ? true : undefined, text: '(none)' }),
      ...MODELS.map((m) => el('option', {
        value: m.id,
        selected: currentReviewModel === m.id ? true : undefined,
        text: m.label,
      })),
    ]);

    const reviewEffortSelect = teamState.review ? el('select', {
      'aria-label': `Team ${team.name} review effort`,
      'data-focus-key': `team-review-effort:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => {
        if (teamState.review) {
          teamState.review.effort = ev.target.value;
          renderAll();
        }
      },
    }, (modelById(teamState.review.modelId)?.efforts || ['high', 'medium', 'low']).map((eff) => el('option', {
      value: eff,
      selected: eff === teamState.review.effort ? true : undefined,
      text: eff,
    }))) : null;

    const roundsInput = el('input', {
      type: 'number',
      min: '1',
      max: '12',
      value: String(teamState.loop ? teamState.loop.maxRounds : 3),
      'aria-label': `Team ${team.name} max rounds`,
      'data-focus-key': `team-loop-rounds:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      oninput: (ev) => {
        if (!teamState.loop) teamState.loop = { maxRounds: 3, judge: null, stopOn: null };
        const val = parseInt(ev.target.value, 10);
        teamState.loop.maxRounds = Math.min(12, Math.max(1, isNaN(val) ? 3 : val));
        renderPreview();
      },
    });

    const currentJudgeModel = teamState.loop && teamState.loop.judge ? teamState.loop.judge.modelId : '';
    const judgeModelSelect = el('select', {
      'aria-label': `Team ${team.name} judge model`,
      'data-focus-key': `team-judge-model:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => {
        const val = ev.target.value;
        if (!teamState.loop) teamState.loop = { maxRounds: 3, judge: null, stopOn: null };
        if (!val) {
          teamState.loop.judge = null;
        } else {
          const m = modelById(val);
          const shouldFillStopOn = !String(teamState.loop.stopOn || '').trim();
          teamState.loop.judge = {
            modelId: val,
            effort: teamState.loop.judge && m && m.efforts.includes(teamState.loop.judge.effort) ? teamState.loop.judge.effort : defaultEffortFor(m),
          };
          if (shouldFillStopOn) {
            teamState.loop.stopOn = TEAM_DEFAULTS.stopOn || 'the landing review returns PASS';
          }
        }
        renderAll();
      },
    }, [
      el('option', { value: '', selected: !currentJudgeModel ? true : undefined, text: '(none)' }),
      ...MODELS.map((m) => el('option', {
        value: m.id,
        selected: currentJudgeModel === m.id ? true : undefined,
        text: m.label,
      })),
    ]);

    const judgeEffortSelect = teamState.loop && teamState.loop.judge ? el('select', {
      'aria-label': `Team ${team.name} judge effort`,
      'data-focus-key': `team-judge-effort:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => {
        if (teamState.loop && teamState.loop.judge) {
          teamState.loop.judge.effort = ev.target.value;
          renderAll();
        }
      },
    }, (modelById(teamState.loop.judge.modelId)?.efforts || ['high', 'medium', 'low']).map((eff) => el('option', {
      value: eff,
      selected: eff === teamState.loop.judge.effort ? true : undefined,
      text: eff,
    }))) : null;

    const stopOnInput = el('input', {
      type: 'text',
      value: (teamState.loop && teamState.loop.stopOn) || '',
      placeholder: 'e.g. the landing review returns PASS',
      'aria-label': `Team ${team.name} stop condition`,
      'data-focus-key': `team-stop-on:${team.id}`,
      onclick: (ev) => ev.stopPropagation(),
      oninput: (ev) => {
        if (!teamState.loop) teamState.loop = { maxRounds: 3, judge: null, stopOn: null };
        teamState.loop.stopOn = ev.target.value;
        renderPreview();
      },
    });

    const deleteBtn = el('button', {
      type: 'button',
      class: 'lp-btn lp-btn--danger lp-team-card__delete',
      'data-team-id': team.id,
      'data-focus-key': `team-delete:${team.id}`,
      'aria-label': `Delete team ${teamState.name || team.id}`,
      disabled: state.teams.length <= 1 ? true : undefined,
      onclick: (ev) => {
        ev.stopPropagation();
        deleteTeam(team.id);
      },
    }, ['Delete']);

    function edgeFieldset(label, fieldName) {
      const otherTeams = state.teams.filter((other) => other.id !== teamState.id);
      const selectedIds = new Set(Array.isArray(teamState[fieldName]) ? teamState[fieldName] : []);
      return el('fieldset', { class: 'lp-team-card__edges' }, [
        el('legend', { text: label }),
        ...otherTeams.map((other) => el('label', { class: 'lp-team-card__edge-option' }, [
          el('input', {
            type: 'checkbox',
            value: other.id,
            checked: selectedIds.has(other.id) ? true : undefined,
            'aria-label': `${label} ${other.name || other.id}`,
            'data-focus-key': `team-${fieldName}:${teamState.id}:${other.id}`,
            onclick: (ev) => ev.stopPropagation(),
            onchange: (ev) => {
              const ids = new Set(Array.isArray(teamState[fieldName]) ? teamState[fieldName] : []);
              if (ev.target.checked) ids.add(other.id);
              else ids.delete(other.id);
              teamState[fieldName] = [...ids].filter((id) => id !== teamState.id);
              renderAll();
            },
          }),
          document.createTextNode(other.name || other.id),
        ])),
      ]);
    }

    const memberSummary = teamMemberLanes.length > 0
      ? teamMemberLanes.map((l) => `${l.id} (${l.title || l.role})`).join(', ')
      : 'No lanes assigned';

    const warningsBox = el('div', { class: 'lp-team-card__warnings' }, teamWarnings.map((w) => {
      const kept = isOverridden(`team:${team.id}`, w.code);
      const badge = el('div', { class: 'lp-warning-badge', role: 'status' }, [
        el('span', { class: 'lp-warning-badge__msg', text: w.message }),
      ]);
      if (kept) {
        badge.appendChild(el('span', { class: 'lp-warning-badge__kept', text: '(kept)' }));
      } else {
        badge.appendChild(el('button', {
          type: 'button',
          class: 'lp-btn lp-btn--ghost lp-warning-badge__keep',
          text: 'Keep anyway',
          onclick: (ev) => {
            ev.stopPropagation();
            keepWarning(`team:${team.id}`, w.code, w.message, team.id);
            renderAll();
          },
        }));
      }
      return badge;
    }));

    const card = el('div', { class: 'lp-team-card', 'data-team-id': team.id }, [
      el('div', { class: 'lp-team-card__grid' }, [
        el('div', { class: 'lp-field' }, [el('label', { text: 'Name' }), nameInput]),
        el('div', { class: 'lp-field' }, [el('label', { text: 'Mandate' }), mandateInput]),
        el('div', { class: 'lp-field' }, [
          el('label', { text: 'Review' }),
          reviewModelSelect,
          ...(reviewEffortSelect ? [reviewEffortSelect] : []),
        ]),
        el('div', { class: 'lp-field' }, [el('label', { text: 'Loop max rounds' }), roundsInput]),
        el('div', { class: 'lp-field' }, [
          el('label', { text: 'Judge' }),
          judgeModelSelect,
          ...(judgeEffortSelect ? [judgeEffortSelect] : []),
        ]),
        el('div', { class: 'lp-field' }, [el('label', { text: 'Stop on' }), stopOnInput]),
        edgeFieldset('Hands to', 'handsTo'),
        edgeFieldset('Depends on', 'dependsOn'),
        el('div', { class: 'lp-team-card__actions' }, [deleteBtn]),
      ]),
      el('div', { class: 'lp-team-card__members' }, [
        el('span', { class: 'lp-tray__label', text: `Members: ${memberSummary}` }),
      ]),
      warningsBox,
    ]);

    container.appendChild(card);
  }
  restoreFocus(focusKey);
}

export function addTeam(name) {
  const requestedName = String(name || '').trim();
  const teamName = requestedName || `Team ${state.teams.length + 1}`;
  const teamIdPrefix = 'team-';
  const maxTeamIdLength = 40;
  const maxCollisionSuffixLength = 3;
  const maxSlugLength = maxTeamIdLength - teamIdPrefix.length - maxCollisionSuffixLength;
  const slug = requestedName.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxSlugLength)
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-') || 'team';
  const baseId = requestedName ? `team-${slug}` : 'team';
  let id = baseId;
  let counter = 2;
  while (state.teams.some((t) => t.id === id)) {
    const suffix = `-${counter}`;
    const collisionBase = baseId.slice(0, maxTeamIdLength - suffix.length).replace(/-+$/g, '');
    id = `${collisionBase}${suffix}`;
    counter += 1;
  }
  const team = makeTeam({ id, name: teamName });
  state.teams.push(team);
  renderAll();
  return team;
}

export function deleteTeam(teamId) {
  if (state.teams.length <= 1) {
    return false;
  }
  const teamIndex = state.teams.findIndex((t) => t.id === teamId);
  if (teamIndex === -1) return false;

  state.teams.splice(teamIndex, 1);
  const firstRemainingTeamId = state.teams[0].id;

  for (const role of ['critic', 'writer', 'researcher']) {
    for (const slot of state.slots[role] || []) {
      if (slot.teamId === teamId) {
        slot.teamId = firstRemainingTeamId;
      }
    }
  }
  if (state.integration.teamId === teamId) {
    state.integration.teamId = firstRemainingTeamId;
  }

  state.overrides = state.overrides.filter((o) => o.teamId !== teamId);

  for (const t of state.teams) {
    t.handsTo = (t.handsTo || []).filter((id) => id !== teamId);
    t.dependsOn = (t.dependsOn || []).filter((id) => id !== teamId);
  }

  renderAll();
  return true;
}

export function handleChartLayoutChange(nextLayout) {
  if (!nextLayout) return;
  if (Array.isArray(nextLayout.teams)) {
    state.teams = nextLayout.teams.map((t) => makeTeam(t));
  }
  if (Array.isArray(nextLayout.lanes)) {
    const currentLayout = buildLayout();
    for (const lane of nextLayout.lanes) {
      if (lane.role === 'integration') {
        if (lane.teamId) state.integration.teamId = lane.teamId;
      } else {
        const slotUid = lane._slotUid || currentLayout.lanes.find((cl) => cl.id === lane.id)?._slotUid;
        if (slotUid) {
          const found = findSlot(slotUid);
          const slot = found ? found.slot : null;
          if (slot && lane.teamId) {
            slot.teamId = lane.teamId;
          }
        }
      }
    }
  }
  renderAll();
}

export const VIEW_KEY = 'ai-usage-dashboard:lane-planner-view';

export function applyView(view) {
  const currentView = view === 'chart' ? 'chart' : 'board';
  try {
    localStorage.setItem(VIEW_KEY, currentView);
  } catch {
    // localStorage might fail in restricted environments
  }
  const boardBtn = document.getElementById('view-toggle-board');
  const chartBtn = document.getElementById('view-toggle-chart');
  const boardEl = document.getElementById('lane-board');
  const chartEl = document.getElementById('team-chart-container');
  const chartViewEl = document.getElementById('team-chart-view');

  if (boardBtn) {
    boardBtn.classList.toggle('is-active', currentView === 'board');
    boardBtn.setAttribute('aria-pressed', currentView === 'board' ? 'true' : 'false');
  }
  if (chartBtn) {
    chartBtn.classList.toggle('is-active', currentView === 'chart');
    chartBtn.setAttribute('aria-pressed', currentView === 'chart' ? 'true' : 'false');
  }
  if (boardEl) {
    if (currentView === 'board') {
      boardEl.removeAttribute('hidden');
    } else {
      boardEl.setAttribute('hidden', '');
    }
  }
  if (chartViewEl) {
    if (currentView === 'chart') chartViewEl.removeAttribute('hidden');
    else chartViewEl.setAttribute('hidden', '');
  }
  if (chartEl) {
    if (currentView === 'chart') {
      chartEl.removeAttribute('hidden');
      if (chartInstance && typeof chartInstance.update === 'function') {
        try {
          chartInstance.update(toApiLayout(buildLayout()));
        } catch {}
      }
    } else {
      chartEl.setAttribute('hidden', '');
    }
  }
  return currentView;
}

export function applyChartMode(mode) {
  chartMode = mode === 'live' ? 'live' : 'planned';
  for (const id of ['chart-mode-planned', 'chart-mode-live']) {
    const button = document.getElementById(id);
    if (button) button.setAttribute('aria-pressed', id === `chart-mode-${chartMode}` ? 'true' : 'false');
  }
  if (chartInstance && typeof chartInstance.setMode === 'function') {
    chartInstance.setMode(chartMode);
  }
  return chartMode;
}

function initChartMode() {
  applyChartMode('planned');
  document.getElementById('chart-mode-planned')?.addEventListener('click', () => applyChartMode('planned'));
  document.getElementById('chart-mode-live')?.addEventListener('click', () => applyChartMode('live'));
}

export function initView() {
  let savedView = 'board';
  try {
    savedView = localStorage.getItem(VIEW_KEY) || 'board';
  } catch {
    savedView = 'board';
  }
  applyView(savedView);

  const boardBtn = document.getElementById('view-toggle-board');
  const chartBtn = document.getElementById('view-toggle-chart');
  if (boardBtn) {
    boardBtn.addEventListener('click', () => applyView('board'));
  }
  if (chartBtn) {
    chartBtn.addEventListener('click', () => applyView('chart'));
  }
}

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

// ---------------------------------------------------------------------
// Status polling
// ---------------------------------------------------------------------

async function pollStatus() {
  const res = await apiFetch('/api/status');
  if (res.ok && res.json) {
    state.status = res.json;
    clearApiError();
    renderAll();
  } else if (!MOCK_ENABLED) {
    // No fabricated pool data: cards keep showing "unknown" (see
    // poolBadgeInfo, which already treats a missing state.status as
    // unknown), and the failure is surfaced rather than hidden.
    showApiError('Could not load pool status from /api/status. Pool badges show "unknown" until this succeeds.');
  }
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
// Layouts menu (save / load / delete / preset), backed by Lane 3's API
// ---------------------------------------------------------------------

function loadPreset(preset) {
  state.slots = { critic: [], writer: [], researcher: [] };
  const layoutToMigrate = {
    schemaVersion: 1,
    lanes: preset.lanes || [],
    teams: preset.teams || [],
  };
  const migrated = migrateLayout(layoutToMigrate);
  state.teams = (migrated.teams || []).map((t) => makeTeam(t));

  for (const laneSpec of preset.lanes) {
    // The catalog's preset carries its integration lane inside `lanes`
    // (Lane 1's PRESETS shape). It is not a droppable slot: apply its
    // completion reviewer and hygiene line to the fixed integration card.
    if (laneSpec.role === 'integration') {
      if (laneSpec.completionReviewer) state.integration.completionReviewer = { ...laneSpec.completionReviewer };
      if (laneSpec.hygiene) state.integration.hygiene = laneSpec.hygiene;
      state.integration.teamId = laneSpec.teamId || 'integration';
      continue;
    }
    if (!state.slots[laneSpec.role]) continue;
    const slot = makeSlot(laneSpec.role);
    slot.teamId = laneSpec.teamId || (migrated.lanes?.find((l) => l.role === laneSpec.role && l.modelId === laneSpec.modelId)?.teamId) || (state.teams[0] ? state.teams[0].id : 'all-lanes');
    if (laneSpec.modelId) {
      slot.assigned = {
        modelId: laneSpec.modelId,
        title: laneSpec.title || '',
        effort: laneSpec.effort || defaultEffortFor(modelById(laneSpec.modelId)),
        ownedPaths: '',
        fallback: laneSpec.fallback ? { modelId: laneSpec.fallback.modelId, effort: laneSpec.fallback.effort } : null,
        agents: laneSpec.agents || '',
        reviewer: laneSpec.role === 'writer' ? { modelId: DEFAULTS.reviewer.modelId, effort: DEFAULTS.reviewer.effort } : undefined,
      };
    }
    state.slots[laneSpec.role].push(slot);
  }
  if (preset.integration && preset.integration.completionReviewer) {
    state.integration.completionReviewer = { ...preset.integration.completionReviewer };
  }
  renderAll();
}

function applySavedLayout(layout) {
  const migrated = migrateLayout(layout);
  state.teams = (migrated.teams || []).map((t) => makeTeam(t));
  state.title = migrated.title || layout.title || state.title;
  state.planId = migrated.planId || layout.planId || state.planId;
  // A loaded plan id was chosen deliberately (typed or saved under that
  // name); auto-derivation from the title must never overwrite it.
  state.planIdEdited = true;
  state.targetDocsDir = migrated.targetDocsDir || layout.targetDocsDir || state.targetDocsDir;
  state.runner = migrated.runner || layout.runner || state.runner;
  state.coordinatorModelId = (migrated.coordinator && migrated.coordinator.modelId) || (layout.coordinator && layout.coordinator.modelId) || state.coordinatorModelId;
  state.slots = { critic: [], writer: [], researcher: [] };
  for (const lane of migrated.lanes || layout.lanes || []) {
    if (lane.role === 'integration') {
      if (lane.completionReviewer) state.integration.completionReviewer = { ...lane.completionReviewer };
      if (lane.hygiene) state.integration.hygiene = lane.hygiene;
      state.integration.teamId = lane.teamId || 'integration';
      continue;
    }
    if (!state.slots[lane.role]) continue;
    const slot = makeSlot(lane.role);
    slot.teamId = lane.teamId || (state.teams[0] ? state.teams[0].id : 'all-lanes');
    // F1: every lane on the wire now names a real modelId (empty slots
    // travel separately as layout.emptySlots counts, recreated below);
    // this guard is defense in depth against a malformed layout rather
    // than a case the normal save/load round trip ever produces.
    if (lane.modelId) {
      slot.assigned = {
        modelId: lane.modelId,
        title: lane.title || '',
        effort: lane.effort || 'high',
        ownedPaths: Array.isArray(lane.ownedPaths) ? lane.ownedPaths.join('\n') : '',
        fallback: lane.fallback ? { modelId: lane.fallback.modelId, effort: lane.fallback.effort } : null,
        agents: lane.agents || '',
        reviewer: lane.reviewer ? { modelId: lane.reviewer.modelId, effort: lane.reviewer.effort } : undefined,
      };
    }
    state.slots[lane.role].push(slot);
  }
  // F1: recreate each role column's empty slots (a saved-layout-only
  // count; see buildLayoutForSave) after every filled slot from `lanes`
  // above, so a loaded layout's column counts match what was saved even
  // though an empty slot carries no lane of its own.
  const emptySlots = layout.emptySlots || {};
  for (const role of ['critic', 'writer', 'researcher']) {
    const count = Number(emptySlots[role]) || 0;
    for (let i = 0; i < count; i += 1) {
      state.slots[role].push(makeSlot(role));
    }
  }
  // The loaded layout's overrides are wire-format (lane-id keyed, against
  // that layout's own numbering at save time); translate them onto this
  // session's freshly minted stable slot uids so "kept" status survives
  // the round trip (see translateWireOverridesToStable above).
  state.overrides = translateWireOverridesToStable(buildLayout(), layout.overrides || []);
  const titleInput = document.getElementById('plan-title-input');
  const idInput = document.getElementById('plan-id-input');
  if (titleInput) titleInput.value = state.title;
  if (idInput) idInput.value = state.planId;
  const heading = document.querySelector('.lp-header__title');
  if (heading) heading.textContent = state.title || 'Lane Planner';
  syncPlanIdValidity();
  renderAll();
}

function findModelByLabelOrId(raw) {
  const norm = String(raw || '').toLowerCase().trim();
  if (!norm) return null;
  return MODELS.find((m) =>
    m.id.toLowerCase() === norm ||
    m.label.toLowerCase() === norm ||
    m.label.toLowerCase().startsWith(norm) ||
    norm.startsWith(m.label.toLowerCase())
  ) || null;
}

function parseReviewerSpec(raw) {
  const norm = String(raw || '').trim();
  if (!norm || norm.toLowerCase() === 'none') return null;
  const parts = norm.split('\u00b7').map((s) => s.trim());
  let modelStr = parts[0];
  if (modelStr.includes('/')) {
    modelStr = modelStr.split('/')[1].trim();
  }
  const model = findModelByLabelOrId(modelStr);
  const effort = parts.length > 1 ? parts[1].toLowerCase() : (model ? defaultEffortFor(model) : 'high');
  return model ? { modelId: model.id, effort } : null;
}

export function stubParsePlanLanes(planText) {
  const text = String(planText || '');
  const lines = text.split('\n');
  let inLanes = false;
  let inFence = false;
  let runner = 'coordinator';
  const warnings = [];
  const lanes = [];

  let currentLane = null;
  let currentAllowlist = false;

  function finishLane() {
    if (!currentLane) return;
    lanes.push(currentLane);
    currentLane = null;
    currentAllowlist = false;
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      if (!inFence && trimmed.startsWith('```allowlist')) {
        currentAllowlist = true;
      } else if (inFence) {
        currentAllowlist = false;
      }
      inFence = !inFence;
      continue;
    }

    if (!inFence && /^##\s+/.test(trimmed)) {
      if (/^##\s+Lanes\b/i.test(trimmed)) {
        inLanes = true;
      } else if (inLanes) {
        finishLane();
        inLanes = false;
        break;
      }
      continue;
    }

    if (!inLanes) continue;

    if (currentAllowlist && inFence && currentLane) {
      if (trimmed && !trimmed.startsWith('```')) {
        currentLane.ownedPaths.push(trimmed);
      }
      continue;
    }

    if (!inFence) {
      const runnerMatch = /^Runner:\s*([^\s(]+)/i.exec(trimmed);
      if (runnerMatch) {
        runner = runnerMatch[1].toLowerCase();
        continue;
      }

      const laneMatch = /^###\s+Lane\s+(\d+):\s*(.*)$/i.exec(trimmed);
      if (laneMatch) {
        finishLane();
        const num = parseInt(laneMatch[1], 10);
        const title = laneMatch[2].trim();
        currentLane = {
          id: `L${num}`,
          number: num,
          title,
          role: 'writer',
          modelId: null,
          effort: 'high',
          fallback: null,
          runtime: 'Codex',
          reviewTier: 'controller',
          worktree: '',
          dependsOn: [],
          agents: '',
          reviewer: null,
          completionReviewer: null,
          hygiene: '',
          ownedPaths: [],
          hasWorkOrder: false,
        };
        continue;
      }

      if (!currentLane) continue;

      const setupMatch = /^Setup:\s*(.+)$/i.exec(trimmed);
      if (setupMatch) {
        const setupStr = setupMatch[1];
        const parts = setupStr.split('\u00b7').map((s) => s.trim());
        if (parts.length >= 1) {
          const fallbackMatch = /\(fallback:\s*([^)]+)\)/i.exec(setupStr);
          const fallbackPart = fallbackMatch ? fallbackMatch[1].trim() : null;

          let rawModel = parts[0].replace(/\(fallback:[^)]+\)/i, '').trim();
          let rawEffort = parts.length > 1 ? parts[1].replace(/\(fallback:[^)]+\)/i, '').trim() : 'high';
          if (parts.length >= 3 && !parts[1].toLowerCase().startsWith('lane:')) {
            rawEffort = parts[1].replace(/\(fallback:[^)]+\)/i, '').trim();
          }
          const effortMatch = /\b(low|medium|high)\b/i.exec(rawEffort);
          if (effortMatch) {
            currentLane.effort = effortMatch[1].toLowerCase();
          }

          const cleanModelLabel = rawModel.replace(/\s+(low|medium|high)$/i, '').trim();
          const matchedModel = findModelByLabelOrId(cleanModelLabel);
          if (matchedModel) {
            currentLane.modelId = matchedModel.id;
          } else {
            currentLane.modelId = null;
            warnings.push(`Unknown model "${cleanModelLabel}" in lane ${currentLane.id}`);
          }

          if (fallbackPart) {
            const fbParts = fallbackPart.split('\u00b7').map((s) => s.trim());
            const fbModelLabel = fbParts[0].trim();
            const fbEffort = fbParts.length > 1 ? fbParts[1].trim().toLowerCase() : 'high';
            const matchedFb = findModelByLabelOrId(fbModelLabel);
            if (matchedFb) {
              currentLane.fallback = { modelId: matchedFb.id, effort: fbEffort };
            } else {
              warnings.push(`Unknown fallback model "${fbModelLabel}" in lane ${currentLane.id}`);
            }
          }

          for (const p of parts) {
            if (/^Lane:\s*(.+)$/i.test(p)) {
              currentLane.runtime = p.replace(/^Lane:\s*/i, '').trim();
            } else if (/^Review:\s*(.+)$/i.test(p)) {
              currentLane.reviewTier = p.replace(/^Review:\s*/i, '').trim();
            }
          }
        }
        continue;
      }

      const worktreeMatch = /^Worktree:\s*(.+)$/i.exec(trimmed);
      if (worktreeMatch) {
        currentLane.worktree = worktreeMatch[1].trim();
        continue;
      }

      const dependsMatch = /^Depends on:\s*(.+)$/i.exec(trimmed);
      if (dependsMatch) {
        const val = dependsMatch[1].trim();
        if (val.toLowerCase() !== 'none') {
          currentLane.dependsOn = val.split(',').map((s) => s.trim()).filter(Boolean);
        }
        continue;
      }

      const agentsMatch = /^Agents:\s*(.+)$/i.exec(trimmed);
      if (agentsMatch) {
        const val = agentsMatch[1].trim();
        if (val.toLowerCase() !== 'none') {
          currentLane.agents = val;
        }
        continue;
      }

      const reviewersMatch = /^Reviewers:\s*(.+)$/i.exec(trimmed);
      if (reviewersMatch) {
        const val = reviewersMatch[1].trim();
        const indepMatch = /independent=([^;]+)/i.exec(val);
        if (indepMatch && indepMatch[1].trim().toLowerCase() !== 'none') {
          const m = parseReviewerSpec(indepMatch[1].trim());
          if (m) {
            currentLane.reviewer = m;
            currentLane.completionReviewer = m;
          }
        }
        continue;
      }

      const hygieneMatch = /^Hygiene:\s*(.+)$/i.exec(trimmed);
      if (hygieneMatch) {
        currentLane.hygiene = hygieneMatch[1].trim();
        continue;
      }
    }
  }

  finishLane();

  for (const lane of lanes) {
    if (lane.role === 'critic' || lane.title.toLowerCase() === 'attack this plan' || /read-only/i.test(lane.worktree)) {
      lane.role = 'critic';
    } else if (lane.role === 'integration' || lane.title.toLowerCase() === 'integration' || (/shared,\s*single writer/i.test(lane.worktree) && lane.completionReviewer)) {
      lane.role = 'integration';
    } else if (lane.role === 'researcher' || /researcher/i.test(lane.title) || /research/i.test(lane.worktree)) {
      lane.role = 'researcher';
    } else {
      lane.role = 'writer';
    }
  }

  const titleMatch = /^#\s+(.+)$/m.exec(text);
  const title = titleMatch ? titleMatch[1].trim() : '';

  return { title, runner, lanes, warnings };
}

export function parsePlanLanes(planText) {
  if (typeof generatorMod.parsePlanLanes === 'function') {
    return generatorMod.parsePlanLanes(planText);
  }
  return stubParsePlanLanes(planText);
}

export function isBoardNotEmpty() {
  const hasFilled = (state.slots.critic || []).some((s) => s.assigned) ||
    (state.slots.writer || []).some((s) => s.assigned) ||
    (state.slots.researcher || []).some((s) => s.assigned);
  if (hasFilled) return true;
  const hasCustomTitles = (state.slots.critic || []).some((s) => s.title && s.title !== 'Attack this plan') ||
    (state.slots.writer || []).some((s) => !!s.title) ||
    (state.slots.researcher || []).some((s) => !!s.title);
  return hasCustomTitles;
}

/**
 * Wave 2 round 3 finding H1 (2026-09-06 completion review): a parsed
 * lane's own verbatim Worktree, Review tier, runtime, Hygiene, Setup
 * line model text, Reviewers line, per-runtime rows, and Depends on
 * list (everything layoutFromParsedPlan already carries, so a
 * generator-level round trip reproduces every one of them byte for
 * byte) used to reach only that function - the board's own slot model
 * dropped every one of them, so importing a plan through the page and
 * writing it straight back rewrote every lane's setup block from
 * scratch even though nothing was edited. Stashing them here, per slot
 * (see loadPlanIntoBoard) and for the integration lane
 * (state.integration.imported below), lets attachOptionalFields and
 * buildLanesFor*Mode's integration entry hand them back to the layout
 * whenever the slot still carries them, exactly as setupBlockLines,
 * worktreePathFor, and reviewTierFor already prefer them over a fresh
 * computation when present. `modelId`/`effort` are carried alongside so
 * a later hand edit to either can be detected (see attachOptionalFields)
 * and win over the stashed modelText/runtime/runtimeRows, which encode
 * the model and effort this lane had when it was imported.
 *
 * Round 4 finding H1: `reviewerModelId`/`reviewerEffort` are carried the
 * same way, alongside reviewTier/reviewersLine, so a later change to
 * the lane's reviewer (its own independent reviewer, or - for the
 * integration lane - its completion reviewer) can be detected the same
 * way (see reviewerUnchangedFrom) and win over the stashed
 * reviewTier/reviewersLine text, which otherwise names the reviewer
 * this lane had when it was imported rather than the one it has now.
 * They come from `resolvedReviewer` - the reviewer value the caller is
 * actually about to put on the slot (or, for the integration lane, on
 * `state.integration.completionReviewer`) - rather than from `lane`
 * itself: a writer lane whose file named no independent reviewer still
 * gets DEFAULTS.reviewer substituted onto its slot at import time (see
 * loadPlanIntoBoard and reviewTierFor's own comment in generator.js for
 * why), so comparing against the raw, possibly-null `lane.reviewer`
 * would flag that substitution itself as a "reviewer changed" edit on
 * every render, even though the user touched nothing. `resolvedReviewer`
 * is null for a role with no reviewer concept at all (critic, or a
 * researcher, which the board never gives a reviewer field either).
 */
function importedSetupFieldsFrom(lane, resolvedReviewer) {
  return {
    modelId: lane.modelId || null,
    effort: lane.effort || null,
    worktree: lane.worktree || null,
    reviewTier: lane.reviewTier || null,
    runtime: lane.runtime || null,
    hygiene: lane.hygiene || null,
    modelText: lane.modelText || null,
    reviewersLine: lane.reviewersLine || null,
    reviewerModelId: resolvedReviewer ? resolvedReviewer.modelId : null,
    reviewerEffort: resolvedReviewer ? (resolvedReviewer.effort || null) : null,
    runtimeRows: lane.runtimeRows && Object.keys(lane.runtimeRows).length ? { ...lane.runtimeRows } : null,
    dependsOn: Array.isArray(lane.dependsOn) ? [...lane.dependsOn] : null,
    // Wave 2 round 8 finding H1: true only for the integration lane
    // whose controller half named a completion reviewer with the
    // "completion review" wording that did not resolve to a catalog
    // model. mergedReviewersLine below pins the whole Reviewers line to
    // this verbatim text whenever it is true, regardless of anything
    // else that could otherwise look like an edit - the board offers no
    // control to edit it (see renderIntegrationColumn), and this is the
    // backstop that keeps a default from ever reaching either half even
    // if state.integration.completionReviewer is touched by some other
    // path.
    completionReviewerUnresolved: Boolean(lane.completionReviewerUnresolved),
  };
}

export function loadPlanIntoBoard(parsed, planText) {
  state.slots = { critic: [], writer: [], researcher: [] };
  if (parsed.runner) state.runner = parsed.runner;
  // Wave 2 finding H-A (2026-09-06 completion review): this function
  // never imported the plan id at all, so state.planId stayed at
  // whatever untouched default the session started with (or whatever
  // an earlier plan left behind) - and since buildLayout always sends
  // state.planId to the server as the layout's own planId, Preview then
  // rewrote every lane's Worktree line against that wrong id, pointing
  // at a run tree that does not exist. Round 3 finding M1: a file's own
  // name only coincidentally matches its real record tree id (a plan
  // named "PLAN-lane-planner-wave2.md" whose run tree is actually
  // "2026-09-06-lane-planner-wave2"), so the file's own text (see
  // planIdFromPlanText) is tried first when it names an id, and the
  // file name (planIdFromPath) is only the fallback for a plan with
  // neither statement nor run tree reference. Marking it edited keeps
  // a later title edit from silently overwriting it again.
  const importedPlanId = planIdFromPlanText(planText) || planIdFromPath(state.existingPlanPath);
  if (importedPlanId) {
    state.planId = importedPlanId;
    state.planIdEdited = true;
    const idInput = /** @type {HTMLInputElement} */ (document.getElementById('plan-id-input'));
    if (idInput) idInput.value = state.planId;
    if (typeof syncPlanIdValidity === 'function') syncPlanIdValidity();
  }
  if (parsed.title) {
    state.title = parsed.title;
    const titleInput = /** @type {HTMLInputElement} */ (document.getElementById('plan-title-input'));
    if (titleInput) titleInput.value = state.title;
    const heading = document.querySelector('.lp-header__title');
    if (heading) heading.textContent = state.title || 'Lane Planner';
  }

  const parsedTeamsResult = typeof parsePlanTeams === 'function' ? parsePlanTeams(planText) : { teams: [], warnings: [] };
  const teamWarnings = parsedTeamsResult && Array.isArray(parsedTeamsResult.warnings) ? parsedTeamsResult.warnings : [];
  const normalizedTeamWarnings = teamWarnings.map((warning) => String(warning));
  parsed.warnings = [...(Array.isArray(parsed.warnings) ? parsed.warnings : []), ...normalizedTeamWarnings];
  state.writeDialog.importWarnings = parsed.warnings.map((warning) => String(warning));
  const importedTeams = parsedTeamsResult && Array.isArray(parsedTeamsResult.teams) ? parsedTeamsResult.teams : [];
  const layoutToMigrate = {
    schemaVersion: importedTeams.length > 0 ? 2 : 1,
    lanes: parsed.lanes || [],
    teams: importedTeams,
  };
  const migrated = migrateLayout(layoutToMigrate);
  state.teams = (migrated.teams || []).map((t) => makeTeam(t));

  for (const lane of parsed.lanes || []) {
    let assignedTeamId = lane.teamId;
    if (!assignedTeamId) {
      const matchTeam = state.teams.find((t) => Array.isArray(t.members) && t.members.includes(lane.id));
      if (matchTeam) {
        assignedTeamId = matchTeam.id;
      } else {
        const migratedLane = (migrated.lanes || []).find((l) => l.id === lane.id);
        if (migratedLane && migratedLane.teamId) {
          assignedTeamId = migratedLane.teamId;
        } else if (lane.role === 'integration') {
          assignedTeamId = defaultIntegrationTeamId();
        } else {
          assignedTeamId = defaultTeamId();
        }
      }
    }

    if (lane.role === 'integration') {
      state.integration.teamId = assignedTeamId;
      if (lane.completionReviewer) {
        state.integration.completionReviewer = { ...lane.completionReviewer };
      }
      // Wave 2 round 8 finding H1: set unconditionally (not gated on
      // truthiness) on every import that carries an integration lane,
      // so a fresh import's real "false" always overrides a stale
      // "true" the previous import left behind. While true,
      // renderIntegrationColumn shows the plan's own controller text
      // read-only instead of a droppable/editable reviewer control -
      // state.integration.completionReviewer is never touched by that
      // display, so it stays at whatever it already was and the
      // Reviewers line patches back byte identical (see
      // reviewerUnchangedFrom/mergedReviewersLine).
      state.integration.completionReviewerUnresolved = Boolean(lane.completionReviewerUnresolved);
      state.integration.completionReviewerRawText = lane.completionReviewerUnresolved
        ? (lane.completionReviewerRawText || null)
        : null;
      if (lane.hygiene) {
        state.integration.hygiene = lane.hygiene;
      }
      if (lane.modelId && modelById(lane.modelId)) {
        state.coordinatorModelId = lane.modelId;
      }
      // Finding H1: stash the integration lane's own verbatim setup
      // fields the same way an ordinary slot does below, so its Worktree,
      // Reviewers, runtime rows, and Setup line text also round trip
      // rather than being rebuilt from just modelId/completionReviewer/
      // hygiene (see buildLanesForNewMode/buildLanesForUpdateMode's
      // integration entry, which reads this back). Round 4 finding H1:
      // `state.integration.completionReviewer` was just set above (to
      // `lane.completionReviewer` when the file named one, otherwise left
      // at whatever it already was, i.e. DEFAULTS.completionReviewer) -
      // that resolved value, not the possibly-null `lane.completionReviewer`
      // itself, is what attachImportedIntegrationFields will compare
      // against later, so it is what must be stashed here too.
      state.integration.imported = importedSetupFieldsFrom(lane, state.integration.completionReviewer);
      continue;
    }

    if (!state.slots[lane.role]) continue;
    const slot = makeSlot(lane.role);
    slot.teamId = assignedTeamId;
    if (!lane.modelId || !modelById(lane.modelId)) {
      // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
      // a parsed lane whose model the catalog does not recognize keeps its
      // slot - with the imported title and a visible "model not
      // recognized" note (see renderSlot) - rather than being dropped
      // silently. `unresolved` distinguishes this from an ordinary blank
      // slot with no title, both for that note and for buildLayout in
      // update mode (see buildLanesForUpdateMode), which must carry it
      // forward with a null modelId so the server preserves its block.
      slot.title = lane.title || '';
      slot.assigned = null;
      slot.unresolved = true;
    } else {
      // Round 4 finding H1: the writer role's own reviewer substitution
      // (an unnamed independent reviewer, i.e. no Reviewers line or an
      // "independent=none" field, falls back to DEFAULTS.reviewer -
      // Decisions locked item 5's plain default single reviewer, not
      // "no reviewer" - see reviewTierFor's own comment in generator.js)
      // is computed once here so both `reviewer:` below and the stashed
      // `imported.reviewerModelId`/`reviewerEffort` agree on the exact
      // value the slot actually carries; comparing the raw (possibly
      // null) `lane.reviewer` against this substituted value would flag
      // every such lane as "reviewer changed" on every render, even
      // when nothing was edited.
      const resolvedReviewer = lane.reviewer
        ? { modelId: lane.reviewer.modelId, effort: lane.reviewer.effort }
        : { modelId: DEFAULTS.reviewer.modelId, effort: DEFAULTS.reviewer.effort };
      slot.assigned = {
        modelId: lane.modelId,
        title: lane.title || '',
        effort: lane.effort || defaultEffortFor(modelById(lane.modelId)),
        ownedPaths: Array.isArray(lane.ownedPaths) ? lane.ownedPaths.join('\n') : (lane.ownedPaths || ''),
        fallback: lane.fallback ? { modelId: lane.fallback.modelId, effort: lane.fallback.effort } : null,
        agents: lane.agents || '',
        reviewer: lane.role === 'writer' ? resolvedReviewer : undefined,
        // Finding H1: the lane's own verbatim setup-block fields, handed
        // back to the layout by attachOptionalFields when this slot is
        // built into a lane again (see buildLanesForNewMode/
        // buildLanesForUpdateMode), unless a later hand edit to the
        // model or effort makes the stashed modelText/runtime/
        // runtimeRows stale.
        imported: importedSetupFieldsFrom(lane, lane.role === 'writer' ? resolvedReviewer : null),
      };
    }
    state.slots[lane.role].push(slot);
  }

  // Carried wave 2 fix (a): update run view picker default path and input
  const defaultRunPath = computeDefaultRunTreePath(state.targetDocsDir, state.planId);
  const runPathInput = /** @type {HTMLInputElement} */ (document.getElementById('run-tree-path-input'));
  if (runPathInput && defaultRunPath) {
    runPathInput.value = defaultRunPath;
  }
  if (runViewInstance && typeof runViewInstance.setPath === 'function' && defaultRunPath) {
    runViewInstance.setPath(defaultRunPath);
  }

  state.overrides = [];
  renderAll();
  announce(`Plan loaded into board: ${(parsed.lanes || []).length} lanes.`);
}

async function toggleLayoutsMenu(forceOpen) {
  const panel = document.getElementById('layouts-menu-panel');
  const btn = document.getElementById('layouts-menu-btn');
  if (!panel || !btn) return;
  const open = forceOpen !== undefined ? forceOpen : panel.hasAttribute('hidden');
  if (!open) {
    panel.setAttribute('hidden', '');
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  // 2026-09-06 landing review: every refresh of this panel (opening it,
  // Delete's own toggleLayoutsMenu(true), and Save current as...'s
  // toggleLayoutsMenu(true) below) wipes and rebuilds every row via
  // panel.innerHTML = '', which destroys whatever row control currently
  // has focus - including, for the Save current as... journey, the very
  // button a caller's dialog just handed focus back to. Capturing and
  // restoring around the rebuild here (the same currentFocusKey/
  // restoreFocus pattern the board already uses) fixes every refresh at
  // once rather than requiring each call site to manage it. Every row
  // control below carries a stable data-focus-key (`layouts-save`,
  // `layouts-load:<name>`, `layouts-delete:<name>`) precisely so the
  // rebuilt row's equivalent control is what gets found again.
  const focusKeyBeforeRebuild = currentFocusKey();
  panel.removeAttribute('hidden');
  btn.setAttribute('aria-expanded', 'true');
  panel.innerHTML = 'Loading...';
  const rows = [];
  rows.push(el('div', { class: 'lp-layouts-menu__row' }, [
    el('span', { text: 'Last run shape (preset)' }),
    el('button', {
      type: 'button',
      text: 'Load',
      'data-focus-key': `layouts-load:${PRESETS[0].id}`,
      onclick: async (ev) => {
        // Stops this click from ever reaching the document-level click-
        // outside listener (2026-09-06 second landing review finding):
        // toggleLayoutsMenu(false) below can otherwise detach this very
        // button from the document before the click finishes bubbling.
        ev.stopPropagation();
        loadPreset(PRESETS[0]);
        await toggleLayoutsMenu(false);
        // Closing (rather than refreshing) the panel does not run
        // toggleLayoutsMenu's own capture/restore dance, so a Load that
        // closes the menu restores focus to the toggle button itself
        // here instead of leaving it on <body>.
        restoreFocus('layouts-toggle');
      },
    }),
  ]));
  // GET /api/lane-planner/layouts only returns { name, savedAt } pairs
  // (not the layout body itself) - a Load click fetches that one layout by
  // name from GET /api/lane-planner/layouts/:name.
  const res = await apiFetch('/api/lane-planner/layouts');
  if (!res.ok && !MOCK_ENABLED) {
    showApiError('Could not load saved layouts from /api/lane-planner/layouts.');
  }
  const saved = (res.ok && res.json && res.json.layouts) || [];
  for (const item of saved) {
    rows.push(el('div', { class: 'lp-layouts-menu__row' }, [
      el('span', { text: item.savedAt ? `${item.name} (saved ${item.savedAt})` : item.name }),
      el('span', {}, [
        el('button', {
          type: 'button',
          text: 'Load',
          'data-focus-key': `layouts-load:${item.name}`,
          onclick: async (ev) => {
            ev.stopPropagation();
            const loadRes = await apiFetch(`/api/lane-planner/layouts/${encodeURIComponent(item.name)}`);
            if (!loadRes.ok || !loadRes.json) {
              if (!MOCK_ENABLED) showApiError(`Could not load the saved layout "${item.name}".`);
              return;
            }
            applySavedLayout(loadRes.json);
            await toggleLayoutsMenu(false);
            restoreFocus('layouts-toggle');
          },
        }),
        el('button', {
          type: 'button',
          class: 'lp-layouts-menu__delete',
          text: 'Delete',
          'data-focus-key': `layouts-delete:${item.name}`,
          onclick: async (ev) => {
            ev.stopPropagation();
            // Medium finding (2026-09-06 completion review): Delete used to
            // fire the DELETE request straight from the click, destroying a
            // saved layout with no chance to back out. Route it through
            // confirmDialog first; on cancel, nothing is sent and focus
            // returns to this row's own Delete button (data-focus-key
            // above, restored explicitly here rather than relying only on
            // confirmDialog's own opener-restore, since the click handler
            // knows exactly which row it must return to).
            const confirmed = await confirmDialog({
              title: 'Delete this layout',
              message: `Delete the saved layout ${item.name}?`,
              confirmLabel: 'Delete',
            });
            if (!confirmed) {
              restoreFocus(`layouts-delete:${item.name}`);
              return;
            }
            const delRes = await apiFetch(`/api/lane-planner/layouts/${encodeURIComponent(item.name)}`, { method: 'DELETE' });
            if (!delRes.ok && !MOCK_ENABLED) {
              showApiError(`Could not delete the saved layout "${item.name}".`);
            }
            toggleLayoutsMenu(true);
          },
        }),
      ]),
    ]));
  }
  rows.push(el('div', { class: 'lp-layouts-menu__row' }, [
    el('button', {
      type: 'button',
      text: 'Save current as...',
      'data-focus-key': 'layouts-save',
      onclick: async (ev) => {
        ev.stopPropagation();
        const name = await promptDialog({
          title: 'Save this layout',
          label: 'Save this layout as',
          pattern: '[a-z0-9][a-z0-9-]{0,39}',
          help: LAYOUT_NAME_HELP,
        });
        // promptDialog's own `pattern` option already rejects (with an
        // inline error, see dialogs.js) any value that would fail
        // LAYOUT_NAME_RE, and only ever resolves with null (Cancel) or a
        // value that already passed it - so there is no reachable
        // invalid-name case left to re-check here.
        if (!name) return;
        // PUT /api/lane-planner/layouts/:name saves the request body AS the
        // layout object directly (symmetric with GET .../:name returning it
        // directly) - not wrapped in { name, layout }. This is the one save
        // path that must carry `emptySlots` (F1): buildLayoutForSave, not
        // plain buildLayout, plus toSavedLayoutPayload rather than
        // toApiLayout, which would strip it.
        const putRes = await apiFetch(`/api/lane-planner/layouts/${encodeURIComponent(name)}`, {
          method: 'PUT',
          body: JSON.stringify(toSavedLayoutPayload(buildLayoutForSave())),
        });
        if (!putRes.ok && !MOCK_ENABLED) {
          const reason = (putRes.json && putRes.json.error) || 'Save failed.';
          showApiError(`Could not save layout "${name}": ${reason}`);
        }
        await toggleLayoutsMenu(true);
      },
    }),
  ]));
  panel.innerHTML = '';
  rows.forEach((r) => panel.appendChild(r));
  restoreFocus(focusKeyBeforeRebuild);
}

// ---------------------------------------------------------------------
// Lane title gate (write dialog)
// ---------------------------------------------------------------------

/** Every filled writer or researcher slot needs a non-empty lane title
 * before the record tree script can build lane files for it, otherwise a
 * lane renders as "### Lane N: " and the script silently drops it. Returns
 * a short, human-readable name for the first such slot (in board order:
 * writer column first, then researcher), or null when every filled slot
 * already has a title. Critic slots are exempt: they keep the fixed
 * "Attack this plan" default title (see buildLayout). */
function firstUntitledLaneLabel() {
  for (const role of ['writer', 'researcher']) {
    const roleLabel = role === 'writer' ? 'Writer' : 'Researcher';
    for (const slot of state.slots[role]) {
      if (!slot.assigned) continue;
      if (String(slot.assigned.title || '').trim()) continue;
      const model = modelById(slot.assigned.modelId);
      const modelLabel = model ? model.label : slot.assigned.modelId;
      return `${roleLabel} lane (${modelLabel})`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// Write dialog
// ---------------------------------------------------------------------

function initWriteDialog() {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('write-dialog'));
  const openBtn = document.getElementById('open-write-dialog-btn');
  const closeBtn = document.getElementById('close-write-dialog-btn');
  const previewBtn = document.getElementById('write-preview-btn');
  const confirmBtn = document.getElementById('write-confirm-btn');
  const targetSelect = /** @type {HTMLSelectElement} */ (document.getElementById('target-dir-select'));
  const existingField = document.getElementById('existing-plan-field');
  const existingSelect = /** @type {HTMLSelectElement} */ (document.getElementById('existing-plan-select'));
  const statusLine = document.getElementById('write-status-line');
  const previewPre = document.getElementById('write-preview-pre');
  const reportBox = document.getElementById('write-report');
  const resultBox = document.getElementById('write-result');
  const planPathText = document.getElementById('write-result-plan-path');
  const copyPlanPathBtn = document.getElementById('copy-plan-path-btn');
  const overwriteWarning = document.getElementById('write-overwrite-warning');
  const overwriteWarningText = document.getElementById('write-overwrite-warning-text');
  const overwriteAckCheckbox = /** @type {HTMLInputElement} */ (document.getElementById('write-overwrite-ack'));
  const zeroLanesWarning = document.getElementById('existing-plan-zero-lanes-warning');
  const loadPlanToBoardBtn = document.getElementById('load-plan-to-board-btn');
  const loadPlanWarnings = document.getElementById('load-plan-warnings');
  const loadPlanWarningsList = document.getElementById('load-plan-warnings-list');
  const titleDiffersWarning = document.getElementById('write-title-differs-warning');
  const titleDiffersWarningText = document.getElementById('write-title-differs-warning-text');
  const titleDiffersAckCheckbox = /** @type {HTMLInputElement} */ (document.getElementById('write-title-differs-ack'));
  const targetPathsLine = document.getElementById('write-target-paths-line');
  const teamsProseWarning = document.getElementById('write-teams-prose-warning');

  // The full { path, title, lanes } records from the latest /plans fetch,
  // kept so the existing-plan select's change handler and the zero-lanes
  // warning can look a plan back up by path without a second request.
  let currentPlans = [];

  copyPlanPathBtn?.addEventListener('click', async () => {
    const text = planPathText?.textContent || '';
    const ok = await copyText(text);
    announce(ok ? 'Plan file path copied.' : 'Copy failed. Select the text and copy it manually.');
  });

  function setStatus(text, tone) {
    if (!statusLine) return;
    statusLine.textContent = text;
    if (tone) statusLine.setAttribute('data-tone', tone);
    else statusLine.removeAttribute('data-tone');
  }

  /** Disables the Confirm button, every place this dialog does that (finding
   * 3, 2026-09-06 completion review). A disabled element cannot hold focus,
   * so if Confirm currently has it, the browser drops focus to <body>,
   * stranding a keyboard or screen reader user with no sense of where they
   * landed. Moving focus to the dialog's own Close button first keeps focus
   * inside the dialog and on a real, always present, always enabled
   * control. */
  function disableConfirmButton() {
    if (!confirmBtn) return;
    if (document.activeElement === confirmBtn) {
      closeBtn?.focus();
    }
    confirmBtn.setAttribute('disabled', '');
  }

  /** Confirm is disabled whenever the latest preview reported an existing
   * file (exists: true, in either write mode) until the "I understand this
   * replaces the existing file" checkbox is checked. This is the only gate
   * on Confirm for an overwrite; every preview resets the checkbox, so a
   * fresh preview always requires a fresh acknowledgement. The lane title
   * gate (see updateWriteGating) always wins over both: an untitled writer
   * or researcher slot keeps Confirm disabled regardless of the overwrite
   * checkbox. */
  function updateConfirmAvailability() {
    if (!confirmBtn) return;
    // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
    // the overwrite acknowledgement checkbox gates Confirm whenever the
    // latest preview reported an existing file OR the currently loaded
    // plan import still carries parse warnings - same single checkbox,
    // same reasoning as an ordinary overwrite (see showPreview, which
    // shows the panel and its message for either reason).
    const overwriteAckRequired = state.writeDialog.previewExists
      || (state.writeDialog.importWarnings && state.writeDialog.importWarnings.length > 0);
    if (firstUntitledLaneLabel()) {
      disableConfirmButton();
    } else if (state.mode === 'update' && !state.existingPlanPath) {
      disableConfirmButton();
    } else if (overwriteAckRequired && !state.writeDialog.overwriteAcked) {
      disableConfirmButton();
    } else if (state.writeDialog.titleDiffersPending && !state.writeDialog.titleDiffersAcked) {
      disableConfirmButton();
    } else {
      confirmBtn.removeAttribute('disabled');
    }
  }

  /** Every filled writer or researcher slot needs a non-empty lane title
   * (see firstUntitledLaneLabel); while one is missing, Preview and Confirm
   * both stay disabled and the status line names the first offending lane
   * instead of the normal "choose a target folder" message. Returns true
   * when the gate is active (caller should not overwrite the status line
   * it just set), false when the dialog's normal flow should continue. */
  function updateWriteGating() {
    const untitled = firstUntitledLaneLabel();
    if (untitled) {
      previewBtn?.setAttribute('disabled', '');
      disableConfirmButton();
      setStatus(`Add a lane title to the untitled ${untitled} before previewing.`, 'error');
      return true;
    }
    // Update mode with no existing plan selected (including the empty-folder
    // case, see refreshPlans) has nothing to diff or write against: Preview
    // and Confirm both stay disabled and the status line says so, exactly
    // like the title gate above.
    if (state.mode === 'update' && !state.existingPlanPath) {
      previewBtn?.setAttribute('disabled', '');
      disableConfirmButton();
      setStatus('Choose an existing plan before previewing.', 'error');
      return true;
    }
    // Confirm's own availability is not touched here: it stays whatever
    // resetDialogResults just set (disabled) until a preview explicitly
    // re-evaluates it via updateConfirmAvailability. Only Preview reacts to
    // the title gate clearing on its own.
    previewBtn?.removeAttribute('disabled');
    return false;
  }

  function renderTeamsProseWarning(data) {
    if (!teamsProseWarning) return;
    const reportDropped = data && data.report && data.report.teamsProseDropped === true;
    const dropped = Boolean(data && data.teamsProseDropped === true) || reportDropped;
    if (dropped) teamsProseWarning.removeAttribute('hidden');
    else teamsProseWarning.setAttribute('hidden', '');
  }

  /** Shared by every place that resets the dialog's results and needs to
   * show either the lane-title gate's error or the normal default status -
   * never both, and never leaving a stale message from before the reset. */
  function refreshGateAndStatus() {
    if (!updateWriteGating()) setStatus('Choose a target folder, then preview.');
  }

  /** Looks up the { path, title, lanes } record for a plan path from the
   * most recent /api/lane-planner/plans response. Returns null when no
   * plans have loaded yet or the path does not match any of them (e.g. the
   * target folder changed since). */
  function planRecordFor(path) {
    return currentPlans.find((p) => p.path === path) || null;
  }

  /** Update mode only: shows a visible warning when the selected existing
   * plan's lanes array is empty or missing, since the write API can only
   * update a lane it recognizes by id - every layout lane will be appended
   * as new instead. Hidden in new-plan mode or once a plan with recognized
   * lanes is selected. */
  function updateZeroLanesWarning() {
    if (!zeroLanesWarning) return;
    const plan = state.mode === 'update' ? planRecordFor(state.existingPlanPath) : null;
    const zeroLanes = !!plan && (!Array.isArray(plan.lanes) || plan.lanes.length === 0);
    if (zeroLanes) {
      zeroLanesWarning.textContent = 'This plan has no recognized lanes yet. Every layout lane will be appended rather than updated.';
      zeroLanesWarning.removeAttribute('hidden');
    } else {
      zeroLanesWarning.setAttribute('hidden', '');
    }
  }

  overwriteAckCheckbox?.addEventListener('change', () => {
    state.writeDialog.overwriteAcked = !!overwriteAckCheckbox.checked;
    updateConfirmAvailability();
  });
  titleDiffersAckCheckbox?.addEventListener('change', () => {
    state.writeDialog.titleDiffersAcked = !!titleDiffersAckCheckbox.checked;
    updateConfirmAvailability();
  });

  async function refreshTargets() {
    const res = await apiFetch('/api/lane-planner/targets');
    if (!res.ok && !MOCK_ENABLED) {
      setStatus('Could not load target folders from /api/lane-planner/targets.', 'error');
      return;
    }
    const targets = (res.ok && res.json && res.json.dirs) || [state.targetDocsDir];
    if (targetSelect) {
      targetSelect.innerHTML = '';
      targets.forEach((t) => targetSelect.appendChild(el('option', { value: t, selected: t === state.targetDocsDir ? true : undefined, text: t })));
    }
  }

  async function refreshPlans() {
    if (!existingSelect) return;
    const res = await apiFetch(`/api/lane-planner/plans?dir=${encodeURIComponent(state.targetDocsDir)}`);
    if (!res.ok && !MOCK_ENABLED) {
      setStatus('Could not load existing plans from /api/lane-planner/plans.', 'error');
      currentPlans = [];
      state.existingPlanPath = null;
      state.existingPlanLanes = [];
      existingSelect.innerHTML = '';
      updateZeroLanesWarning();
      // Keep the specific "could not load" message above; only apply the
      // gate's disabling, not its own status text (refreshGateAndStatus
      // would overwrite the message just set).
      previewBtn?.setAttribute('disabled', '');
      disableConfirmButton();
      renderAll();
      return;
    }
    const plans = (res.ok && res.json && res.json.plans) || [];
    currentPlans = plans;
    existingSelect.innerHTML = '';
    if (!plans.length) {
      // A folder with no PLAN-*.md files must not keep the previous
      // folder's selection around (it no longer means anything here): clear
      // it, show a disabled placeholder in the picker, and let the gating
      // functions below disable Preview/Confirm until a real plan exists.
      state.existingPlanPath = null;
      state.existingPlanLanes = [];
      existingSelect.appendChild(el('option', { value: '', text: 'No plans in this folder', disabled: true, selected: true }));
      loadPlanToBoardBtn?.setAttribute('disabled', '');
      updateZeroLanesWarning();
      refreshGateAndStatus();
      // Clearing existingPlanPath/Lanes changes what buildLayout() (update
      // mode) computes: refresh the board/preview behind the dialog too.
      renderAll();
      return;
    }
    plans.forEach((p) => {
      const laneCount = Array.isArray(p.lanes) ? p.lanes.length : 0;
      const label = `${basenameOf(p.path)} (${laneCount} lane${laneCount === 1 ? '' : 's'})`;
      existingSelect.appendChild(el('option', { value: p.path, text: label }));
    });
    // Keep the current selection when it is still present in the refreshed
    // list (H-A, wave 2 round 5): a dialog reopen must not silently snap
    // the picker back to the folder's first plan while the rest of the
    // dialog (and the board behind it) still reflects the plan actually
    // loaded. Only fall back to plans[0] when the current path is gone.
    const stillPresent = state.existingPlanPath && plans.some((p) => p.path === state.existingPlanPath);
    const chosen = stillPresent ? state.existingPlanPath : plans[0].path;
    state.existingPlanPath = chosen;
    state.existingPlanLanes = (planRecordFor(chosen) || {}).lanes || [];
    existingSelect.value = chosen;
    loadPlanToBoardBtn?.removeAttribute('disabled');
    updateZeroLanesWarning();
    refreshGateAndStatus();
    renderAll();
  }

  loadPlanToBoardBtn?.addEventListener('click', async () => {
    if (!state.existingPlanPath) return;
    setStatus('Loading plan...');
    if (loadPlanWarnings) loadPlanWarnings.setAttribute('hidden', '');
    if (loadPlanWarningsList) loadPlanWarningsList.innerHTML = '';
    const res = await apiFetch(`/api/lane-planner/plan?path=${encodeURIComponent(state.existingPlanPath)}`);
    if (!res.ok || !res.json) {
      setStatus(errorTextFrom(res, 'Could not load plan from /api/lane-planner/plan.'), 'error');
      return;
    }
    const markdown = res.json.markdown || res.json.text || res.json.content || (typeof res.json === 'string' ? res.json : '');
    const parsed = parsePlanLanes(markdown);
    const laneCount = Array.isArray(parsed.lanes) ? parsed.lanes.length : 0;
    if (isBoardNotEmpty()) {
      // Bug fix (2026-09-06 merge review): confirmDialog takes a single
      // { title, message, confirmLabel } object (see dialogs.js) - the
      // previous call here passed a bare string plus an unrecognized
      // `okText` option, so the confirmation text and button label were
      // both silently dropped in favor of the generic defaults.
      const confirmed = await confirmDialog({
        title: 'Replace current board',
        message: `Replace current board with the ${laneCount} lanes from this plan?`,
        confirmLabel: 'Replace board',
      });
      if (!confirmed) {
        setStatus('Import cancelled.');
        return;
      }
    }
    loadPlanIntoBoard(parsed, markdown);
    // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
    // remember this import's parse warnings so the Write dialog can both
    // show them (already handled below) and require the overwrite
    // acknowledgement checkbox before Confirm while any remain (see
    // showPreview and updateConfirmAvailability).
    const importWarnings = Array.isArray(parsed.warnings) ? parsed.warnings.map((warning) => String(warning)) : [];
    parsed.warnings = importWarnings;
    state.writeDialog.importWarnings = [...importWarnings];
    if (importWarnings.length && loadPlanWarnings && loadPlanWarningsList) {
      loadPlanWarningsList.innerHTML = '';
      importWarnings.forEach((w) => {
        loadPlanWarningsList.appendChild(el('li', { text: w }));
      });
      loadPlanWarnings.removeAttribute('hidden');
    }
    setStatus(`Loaded ${laneCount} lanes into the board.`, 'ok');
  });

  openBtn?.addEventListener('click', async () => {
    state.targetDocsDir = targetSelect?.value || state.targetDocsDir;
    resetDialogResults();
    refreshGateAndStatus();
    dialog.showModal();
    // These run after showModal so the dialog is visibly open while they
    // load; each sets its own error status on failure, which must survive
    // (not be stomped by the generic message set just above).
    await refreshTargets();
    if (state.mode === 'update') await refreshPlans();
  });
  closeBtn?.addEventListener('click', () => dialog.close());

  // A previous preview/confirm's output must never linger once the target,
  // mode, or existing plan changes underneath it: it would show a stale
  // diff, a stale written-paths list, or a stale sha256 next to a fresh
  // request. Reset every result surface back to "not previewed yet".
  function resetDialogResults() {
    if (previewPre) { previewPre.textContent = ''; previewPre.setAttribute('hidden', ''); }
    if (reportBox) reportBox.setAttribute('hidden', '');
    if (resultBox) resultBox.setAttribute('hidden', '');
    const warningsBox = document.getElementById('write-result-warnings');
    if (warningsBox) warningsBox.setAttribute('hidden', '');
    if (loadPlanWarnings) loadPlanWarnings.setAttribute('hidden', '');
    if (loadPlanWarningsList) loadPlanWarningsList.innerHTML = '';
    if (overwriteWarning) overwriteWarning.setAttribute('hidden', '');
    if (overwriteWarningText) overwriteWarningText.textContent = '';
    if (overwriteAckCheckbox) overwriteAckCheckbox.checked = false;
    if (titleDiffersWarning) titleDiffersWarning.setAttribute('hidden', '');
    if (titleDiffersWarningText) titleDiffersWarningText.textContent = '';
    if (titleDiffersAckCheckbox) titleDiffersAckCheckbox.checked = false;
    if (teamsProseWarning) teamsProseWarning.setAttribute('hidden', '');
    if (targetPathsLine) { targetPathsLine.textContent = ''; targetPathsLine.setAttribute('hidden', ''); }
    disableConfirmButton();
    state.writeDialog.previewSha256 = null;
    state.writeDialog.previewText = '';
    state.writeDialog.previewExists = false;
    state.writeDialog.overwriteAcked = false;
    state.writeDialog.titleDiffersPending = false;
    state.writeDialog.titleDiffersAcked = false;
  }

  document.querySelectorAll('[data-write-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.getAttribute('data-write-mode');
      state.mode = mode;
      document.querySelectorAll('[data-write-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      if (existingField) existingField.toggleAttribute('hidden', mode !== 'update');
      resetDialogResults();
      refreshGateAndStatus();
      // buildLayout()'s lane-id assignment and the always-visible preview
      // pane's label (see renderPreview) both depend on state.mode: a mode
      // switch must refresh the board/preview behind the dialog, not just
      // this dialog's own fields.
      renderAll();
      if (mode === 'update') {
        if (state.existingPlanPath) loadPlanToBoardBtn?.removeAttribute('disabled');
        else loadPlanToBoardBtn?.setAttribute('disabled', '');
        await refreshPlans();
      } else {
        updateZeroLanesWarning();
      }
    });
  });

  targetSelect?.addEventListener('change', async () => {
    state.targetDocsDir = targetSelect.value;
    resetDialogResults();
    refreshGateAndStatus();
    if (state.mode === 'update') await refreshPlans();
  });
  existingSelect?.addEventListener('change', () => {
    state.existingPlanPath = existingSelect.value || null;
    state.existingPlanLanes = (planRecordFor(state.existingPlanPath) || {}).lanes || [];
    if (state.existingPlanPath) {
      loadPlanToBoardBtn?.removeAttribute('disabled');
    } else {
      loadPlanToBoardBtn?.setAttribute('disabled', '');
    }
    resetDialogResults();
    refreshGateAndStatus();
    updateZeroLanesWarning();
    // The selected plan's lanes feed buildLayout()'s update-mode id
    // matching: refresh the board/preview behind the dialog too.
    renderAll();
  });

  function fillReportList(id, items) {
    const ul = document.getElementById(id);
    if (!ul) return;
    ul.innerHTML = '';
    (items || []).forEach((i) => ul.appendChild(el('li', { text: i })));
    if (!items || !items.length) ul.appendChild(el('li', { text: '(none)' }));
  }

  /** Renders one preview response ({ targetPath, exists, sha256, text, diff,
   * report, runTreeCommand, runTreePath }) into the dialog. Shared by a
   * normal Preview click and a 409 write response's embedded fresh preview. */
  function showPreview(data) {
    state.writeDialog.previewSha256 = data.sha256 ?? null;
    state.writeDialog.previewText = data.diff ?? data.text ?? '';
    // Every fresh preview resets both acknowledgements: a checkbox checked
    // against a previous preview must never carry forward and silently
    // clear a gate on this one, in either write mode.
    state.writeDialog.previewExists = !!data.exists;
    renderTeamsProseWarning(data);
    state.writeDialog.overwriteAcked = false;
    if (overwriteAckCheckbox) overwriteAckCheckbox.checked = false;
    // Coordinator ruling (2026-09-06 plan critique, unresolved imports): the
    // same overwrite panel and checkbox also cover a loaded plan's parse
    // warnings (see loadPlanToBoardBtn and updateConfirmAvailability),
    // shown even when this preview itself reports no existing-file
    // conflict, so there is a visible checkbox for the user to satisfy.
    const importWarnings = state.writeDialog.importWarnings || [];
    if (overwriteWarning) {
      if (data.exists) {
        if (overwriteWarningText) {
          overwriteWarningText.textContent = importWarnings.length
            ? `This will overwrite an existing file: ${data.targetPath}. The loaded plan also had ${importWarnings.length} parse warning(s); review them above.`
            : `This will overwrite an existing file: ${data.targetPath}`;
        }
        overwriteWarning.removeAttribute('hidden');
      } else if (importWarnings.length) {
        if (overwriteWarningText) {
          overwriteWarningText.textContent = `The loaded plan had ${importWarnings.length} parse warning(s); review them above before writing.`;
        }
        overwriteWarning.removeAttribute('hidden');
      } else {
        overwriteWarning.setAttribute('hidden', '');
      }
    }
    // Update mode: when the report names lanes whose file title no longer
    // matches this layout's title for that id (a stale /plans cache, a
    // concurrent edit, or a role mix that no longer lines up), a second,
    // distinct checkbox gates Confirm - separate from the overwrite
    // checkbox above, since this is a narrower and more surprising risk
    // (the wrong section gets rewritten, not just the whole file).
    const titleDiffers = (data.report && data.report.titleDiffers) || [];
    state.writeDialog.titleDiffersPending = titleDiffers.length > 0;
    state.writeDialog.titleDiffersAcked = false;
    if (titleDiffersAckCheckbox) titleDiffersAckCheckbox.checked = false;
    if (titleDiffersWarning) {
      if (titleDiffers.length) {
        if (titleDiffersWarningText) {
          titleDiffersWarningText.textContent = `Lane numbers no longer line up with the file: ${titleDiffers.join('; ')}`;
        }
        titleDiffersWarning.removeAttribute('hidden');
      } else {
        titleDiffersWarning.setAttribute('hidden', '');
      }
    }
    // The record tree location is invisible until Confirm actually runs the
    // script; showing it next to the target path here lets it be reviewed
    // before committing to the write.
    if (targetPathsLine) {
      if (data.targetPath || data.runTreePath) {
        targetPathsLine.textContent = `Target: ${data.targetPath || '(unknown)'}    Record tree: ${data.runTreePath || '(unknown)'}`;
        targetPathsLine.removeAttribute('hidden');
      } else {
        targetPathsLine.setAttribute('hidden', '');
      }
    }
    if (previewPre) {
      previewPre.textContent = state.writeDialog.previewText;
      previewPre.removeAttribute('hidden');
    }
    if (data.report && reportBox) {
      reportBox.removeAttribute('hidden');
      fillReportList('write-report-updated', data.report.updated);
      fillReportList('write-report-appended', data.report.appended);
      fillReportList('write-report-flagged-missing', data.report.flaggedMissing);
      fillReportList('write-report-title-differs', data.report.titleDiffers);
    } else if (reportBox) {
      reportBox.setAttribute('hidden', '');
    }
  }

  /** Every non-2xx response from the Write API carries a JSON body with an
   * `error` string (400 fence/validation, 403 guard, 413 body too large, 503
   * generator module missing); show it verbatim rather than a generic
   * message. */
  function errorTextFrom(res, fallback) {
    return (res.json && res.json.error) || fallback;
  }

  previewBtn?.addEventListener('click', async () => {
    resetDialogResults();
    setStatus('Requesting preview...');
    const layout = toApiLayout(buildLayout());
    const res = await apiFetch('/api/lane-planner/preview', {
      method: 'POST',
      body: JSON.stringify({ layout }),
    });
    if (!res.ok || !res.json) {
      setStatus(errorTextFrom(res, 'Preview failed. Check the target folder and try again.'), 'error');
      return;
    }
    showPreview(res.json);
    if (res.json.exists) {
      setStatus('Preview ready. This will overwrite an existing file: check the box below, then confirm.', 'ok');
    } else {
      setStatus('Preview ready. Review it, then confirm.', 'ok');
    }
    updateConfirmAvailability();
  });

  confirmBtn?.addEventListener('click', async () => {
    setStatus('Writing...');
    const layout = toApiLayout(buildLayout());
    const res = await apiFetch('/api/lane-planner/write', {
      method: 'POST',
      body: JSON.stringify({ layout, confirm: true, sha256: state.writeDialog.previewSha256 }),
    });
    if (res.status === 409) {
      // Body is { error, preview }: show the fresh preview and require a
      // new confirm rather than auto-retrying the write.
      const freshPreview = res.json && res.json.preview;
      if (freshPreview) showPreview(freshPreview);
      // showPreview always resets the overwrite acknowledgement (see its own
      // comment): re-apply the gate so Confirm goes back to disabled when
      // the refreshed preview still reports an existing file.
      updateConfirmAvailability();
      setStatus(errorTextFrom(res, 'The file changed since the preview. Refreshed the preview above, review it and confirm again.'), 'error');
      return;
    }
    if (!res.ok || !res.json) {
      let fallback = 'Write failed. Nothing was overwritten.';
      if (res.status === 503) fallback = 'Write failed: the generator module is missing.';
      else if (res.status === 403) fallback = 'Write failed: not allowed.';
      else if (res.status === 400) fallback = 'Write failed: the request was rejected (fence or validation).';
      else if (res.status === 413) fallback = 'Write failed: the request body was too large.';
      setStatus(errorTextFrom(res, fallback), 'error');
      return;
    }
    const data = res.json;
    if (resultBox) {
      resultBox.removeAttribute('hidden');
      const ul = document.getElementById('write-result-paths');
      if (ul) {
        ul.innerHTML = '';
        (data.written || []).forEach((p) => ul.appendChild(el('li', { text: p })));
      }
      const scriptPre = document.getElementById('write-result-script');
      if (scriptPre) {
        const exitLine = typeof data.scriptExitCode === 'number' ? `(exit ${data.scriptExitCode})\n` : '';
        scriptPre.textContent = exitLine + (data.scriptOutput || '');
      }
      const warningsBox = document.getElementById('write-result-warnings');
      const warningsList = document.getElementById('write-result-warnings-list');
      if (warningsBox && warningsList) {
        warningsList.innerHTML = '';
        const warnings = data.scriptWarnings || [];
        if (warnings.length) {
          warnings.forEach((w) => warningsList.appendChild(el('li', { class: 'lp-status-line', 'data-tone': 'error', text: w })));
          warningsBox.removeAttribute('hidden');
        } else {
          warningsBox.setAttribute('hidden', '');
        }
      }
      // ordersSkipped names every order file left byte for byte because its
      // first line was not the marker (a hand edit removed it, protecting
      // hand-written prose). It is its own labeled list, separate from
      // scriptWarnings, since it is not a warning about the script: it is a
      // report of which orders were deliberately not touched.
      const ordersSkippedBox = document.getElementById('write-result-orders-skipped');
      const ordersSkippedList = document.getElementById('write-result-orders-skipped-list');
      if (ordersSkippedBox && ordersSkippedList) {
        ordersSkippedList.innerHTML = '';
        const ordersSkipped = data.ordersSkipped || [];
        if (ordersSkipped.length) {
          ordersSkipped.forEach((p) => ordersSkippedList.appendChild(el('li', { text: p })));
          ordersSkippedBox.removeAttribute('hidden');
        } else {
          ordersSkippedBox.setAttribute('hidden', '');
        }
      }
      // A file:// link is blocked by the browser from an http page, so the
      // path is shown as selectable text with a Copy path button instead
      // (same pattern as the kickoff prompt's copy button) rather than as
      // a link that would never actually open.
      if (planPathText && data.planPath) {
        planPathText.textContent = data.planPath;
      }
    }
    // The status line's precedence (script failure outranks warnings and
    // ordersSkipped, either of which outranks plain success) lives in
    // writeStatusFor, a pure function of `data` kept outside this handler
    // so it is directly unit testable. The script's own output stays
    // visible either way (see resultBox / scriptPre above, which are
    // shown unconditionally).
    const result = writeStatusFor(data);
    setStatus(result.text, result.tone);
    disableConfirmButton();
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
  makeSlot,
  findSlot,
  parsePlanTeams,
  assignToSlot,
  defaultFallbackFor,
  loadPreset,
  buildLayout,
  buildLayoutForSave,
  toApiLayout,
  toSavedLayoutPayload,
  applySavedLayout,
  removeLastRemovableSlot,
};
