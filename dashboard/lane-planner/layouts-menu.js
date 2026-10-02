// @ts-check
/**
 * Lane Planner layouts menu: load a preset, save, load and delete a named
 * layout, and parse a plan file into the board. Moved verbatim from app.js
 * by the app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
 *
 * computeDefaultRunTreePath, runViewInstance and syncPlanIdValidity stay in
 * app.js with the run-view mounting and the plan identity fields, so this
 * module reads them from there. It is inside the plan's one allowed cycle
 * and must not read an app.js or board.js binding while it loads, only
 * inside a function.
 */
import { ALL_MODELS, MODELS, DEFAULTS, PRESETS } from './catalog.js';
import * as generatorMod from './generator.js';
import { promptDialog, confirmDialog } from './dialogs.js';
import { makeTeam, migrateLayout, parsePlanTeams } from './teams.js';
import { announce, el, planIdFromPath, planIdFromPlanText } from './util.js';
import { currentFocusKey, restoreFocus, showApiError } from './focus.js';
import { LAYOUT_NAME_HELP, MOCK_ENABLED, apiFetch } from './api.js';
import { defaultEffortFor, defaultIntegrationTeamId, defaultTeamId, makeSlot, modelById, state } from './state.js';
import { buildLayout, buildLayoutForSave, toSavedLayoutPayload } from './layout.js';
import { translateWireOverridesToStable } from './warnings.js';
import { renderAll } from './board.js';
import { computeDefaultRunTreePath, runViewInstance, syncPlanIdValidity } from './app.js';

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
  return ALL_MODELS.find((m) => m.id.toLowerCase() === norm || m.label.toLowerCase() === norm) || MODELS.find((m) =>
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

export { applySavedLayout, loadPreset, toggleLayoutsMenu };
