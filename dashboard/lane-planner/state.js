// @ts-check
/**
 * Lane Planner page state: `state`, the slot sequence counter, makeSlot,
 * model helpers, the initial state and slotRegistry. Moved verbatim from
 * app.js by the app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md). `state` and `nextSlotSeq` are
 * assigned only in this module; other modules read them through the live
 * import binding.
 */
import { MODELS, DEFAULTS, TEAM_DEFAULTS, findModel } from './catalog.js';
import { makeTeam } from './teams.js';
import { todayStamp } from './util.js';

// ---------------------------------------------------------------------
// State
// ---------------------------------------------------------------------

let state = null;

function defaultTeamId() {
  if (state && Array.isArray(state.teams) && state.teams.length > 0) {
    const nonInt = state.teams.find((t) => t.id !== 'integration');
    return nonInt ? nonInt.id : state.teams[0].id;
  }
  return 'all-lanes';
}
function defaultIntegrationTeamId() {
  const found = (state && state.teams) ? state.teams.find((t) => t.id === 'integration') : null;
  return found ? found.id : defaultTeamId();
}

let nextSlotSeq = 0;
function makeSlot(role) {
  nextSlotSeq += 1;
  return { uid: `slot-${role}-${nextSlotSeq}`, role, assigned: null, teamId: defaultTeamId() };
}

function coordinatorModels() {
  return MODELS.filter((m) => m.allowedRoles.includes('coordinator'));
}
function nonCoordinatorModels() {
  return MODELS.filter((m) => !m.coordinatorOnly);
}
function modelById(id) {
  return findModel(id);
}
function defaultEffortFor(model) {
  if (!model) return 'high';
  return model.efforts.includes('high') ? 'high' : model.efforts[0];
}

/** The "Lane: <Runtime>" a given model id runs on, matching generator.js's
 * own runtimeLabelFor exactly (that function is not exported, so this is
 * kept in step by hand). Used only by attachOptionalFields (finding H1)
 * to know which runtime row in an imported lane's stashed runtimeRows is
 * this lane's own - the one row that must recompute fresh, rather than
 * stay stashed, once a hand edit changes this slot's model or effort. */
function runtimeLabelForModelId(modelId) {
  const model = modelById(modelId);
  if (!model) return 'Claude';
  if (model.runtime === 'codex-dispatch') return 'Codex';
  if (model.runtime === 'agy') return 'Antigravity';
  return 'Claude';
}

const defaultCoordinator = coordinatorModels()[0] || { id: DEFAULTS.coordinator.modelId, efforts: ['high'] };

state = {
  title: 'Lane Planner',
  planId: `${todayStamp()}-lane-planner`,
  planIdEdited: false,
  targetDocsDir: '/Users/anthony/Projects/docs',
  mode: 'new',
  existingPlanPath: null,
  // The selected existing plan's own lanes ([{ id, title }]), as last
  // fetched from GET /api/lane-planner/plans. Update mode's lane-id
  // assignment (see buildLanesForUpdateMode) matches board slots against
  // this by title so a board slot lands on the file lane it actually
  // corresponds to, instead of a positionally-coincidental one.
  existingPlanLanes: [],
  runner: 'coordinator',
  coordinatorModelId: defaultCoordinator.id,
  teams: [
    makeTeam({
      id: 'all-lanes',
      name: 'All lanes',
      mandate: '',
      members: ['L0', 'L1'],
      review: { ...TEAM_DEFAULTS.review },
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: ['integration'],
      dependsOn: [],
    }),
    makeTeam({
      id: 'integration',
      name: 'Integration',
      mandate: '',
      members: ['L2'],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: ['all-lanes'],
    }),
  ],
  slots: {
    critic: [makeSlot('critic')],
    writer: [makeSlot('writer')],
    researcher: [],
  },
  integration: {
    teamId: 'integration',
    completionReviewer: { modelId: DEFAULTS.completionReviewer.modelId, effort: DEFAULTS.completionReviewer.effort },
    hygiene: DEFAULTS.hygiene,
    // Wave 2 round 8 finding H1: true when the imported plan's Reviewers
    // line named its completion reviewer in the controller half using
    // the "completion review" wording but the text did not resolve to a
    // catalog model (see generator.js's parsePlanLanes). While true, the
    // board renders the completion reviewer slot read-only, showing
    // completionReviewerRawText instead of an editable model/effort
    // control, so completionReviewer never drifts from its own default
    // and no default value is ever written back into the Reviewers line.
    completionReviewerUnresolved: false,
    completionReviewerRawText: null,
  },
  overrides: [],
  status: null,
  selectedCardId: null,
  selectedSlotUid: null,
  dragCardId: null,
  writeDialog: {
    previewSha256: null,
    previewText: '',
    previewExists: false,
    overwriteAcked: false,
    // Update mode: whether the latest preview's report carried any
    // titleDiffers entries (a lane id whose file title does not match this
    // layout's title for it), and whether the second "I understand these
    // lanes will be rewritten" checkbox has been checked for that preview.
    titleDiffersPending: false,
    titleDiffersAcked: false,
    // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
    // parse warnings from the most recent "Load this plan into the board"
    // (see initWriteDialog's loadPlanToBoardBtn handler and
    // loadPlanIntoBoard). Non-empty means the overwrite acknowledgement
    // checkbox is required before Confirm, same as an existing-file
    // overwrite (see updateConfirmAvailability and showPreview).
    importWarnings: [],
  },
};

// slotUid -> DOM element registry so drop/keyboard handlers can find each other
const slotRegistry = new Map();

export { coordinatorModels, defaultEffortFor, defaultIntegrationTeamId, defaultTeamId, makeSlot, modelById, nonCoordinatorModels, runtimeLabelForModelId, slotRegistry, state };
