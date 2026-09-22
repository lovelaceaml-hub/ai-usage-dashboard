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
import { poolStateFor } from './rules.js';
import * as rulesMod from './rules.js';
import * as generatorMod from './generator.js';
import { promptDialog, confirmDialog, isDialogOpen } from './dialogs.js';
import { makeTeam, migrateLayout, parsePlanTeams } from './teams.js';
import { PLAN_ID_HELP, announce, basenameOf, el, planIdFromPath, planIdFromPlanText, slugify, todayStamp, validatePlanId } from './util.js';
import { clearApiError, copyText, currentFocusKey, restoreFocus, showApiError } from './focus.js';
import { LAYOUT_NAME_HELP, MOCK_ENABLED, apiFetch, fetchJson, runViewFetchJson } from './api.js';
import { defaultEffortFor, defaultIntegrationTeamId, defaultTeamId, makeSlot, modelById, runtimeLabelForModelId, state } from './state.js';
import { buildLayout, buildLayoutForSave, toApiLayout, toSavedLayoutPayload } from './layout.js';
import { translateWireOverridesToStable } from './warnings.js';
import { poolBadgeInfo, restartCountdownTick } from './pool-badges.js';
import { addTeam, clearSelection, handleChartLayoutChange, initChartMode, initView, renderAll, renderPreview, writeStatusFor } from './board.js';

// Names app.js exported before the split that now live in split modules
// (the app.js split keeps every export, fixed decision 3).
export { makeTeamFallback } from './teams.js';
export { resolveFocusKey } from './focus.js';
export { fetchJson, mockPlan, mockRun, runViewFetchJson } from './api.js';
export { swapSlotWithFallback } from './warnings.js';
export { formatResetCountdown, serverCountdownText, tickCountdownNodes } from './pool-badges.js';
export { VIEW_KEY, addTeam, applyChartMode, applyView, assignToSlot, defaultFallbackFor, deleteTeam, findSlot, handleChartLayoutChange, initView, ownedPathsDisabledFor, removeLastRemovableSlot, renderTeamsStrip, writeStatusFor } from './board.js';

// chartInstance, chartMode and setChartMode are not baseline exports: they
// are the split's own structure. board.js reads the two lets and writes the
// mode through the setter, and they stay here with the chart mounting, so
// unlike a temporary export nothing later removes them.
export { chartInstance, chartMode };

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

/** board.js's applyChartMode sets the mode; chartMode lives here with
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
  poolBadgeInfo,
  parsePlanTeams,
  loadPreset,
  buildLayout,
  buildLayoutForSave,
  toApiLayout,
  toSavedLayoutPayload,
  applySavedLayout,
};
