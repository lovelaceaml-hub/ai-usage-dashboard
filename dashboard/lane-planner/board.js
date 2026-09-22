// @ts-check
/**
 * Lane Planner board: the columns and teams strip, the view and chart-mode
 * toggles, and renderBoard()/renderAll(). Moved verbatim from app.js by the
 * app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md); the board.js split
 * (docs/PLAN-2026-09-BOARD-JS-SPLIT.md) Section 1 then moved card and slot
 * selection to selection.js, slot lookup and assignment to assign.js, and
 * the plan and kickoff preview to preview.js, and Section 2 moved the model
 * tray with its touch drag to tray.js and the slot rendering to slot.js.
 *
 * chartInstance and chartMode stay in app.js with the chart mounting, so
 * applyChartMode writes the mode through setChartMode (allowlisted
 * substitution 2). This module is inside the plan's allowed cycle and must
 * not read an app.js, warnings.js, selection.js, tray.js, slot.js or
 * preview.js binding while it loads, only inside a function.
 */
import { MODELS } from './catalog.js';
import { checkLayout } from './rules.js';
import { TEAM_DEFAULTS, makeTeam } from './teams.js';
import { announce, el } from './util.js';
import { currentFocusKey, restoreFocus } from './focus.js';
import { coordinatorModels, defaultEffortFor, defaultIntegrationTeamId, makeSlot, modelById, state } from './state.js';
import { buildLayout, toApiLayout } from './layout.js';
import { findSlot } from './assign.js';
import { isOverridden, keepWarning, renderWarningBadges, stableSlotUidForWireSlotId } from './warnings.js';
import { restartCountdownTick } from './pool-badges.js';
import { renderTray } from './tray.js';
import { laneIdForSlot, removeLastRemovableSlot, renderReadOnlyCompletionReviewerBlock, renderReviewerBlock, renderSlot } from './slot.js';
import { renderPreview } from './preview.js';
import { chartInstance, chartMode, setChartMode } from './app.js';

// ---------------------------------------------------------------------
// Rendering: board (columns + integration)
// ---------------------------------------------------------------------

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
  setChartMode(mode === 'live' ? 'live' : 'planned');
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

export { initChartMode, renderAll };
