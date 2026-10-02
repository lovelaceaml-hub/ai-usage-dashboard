// @ts-check
/**
 * Lane Planner teams strip: renderTeamsStrip, the per-team cards under the
 * board with their model, effort, hands-to and depends-on controls, plus
 * addTeam and deleteTeam. Moved verbatim from board.js by the board.js split
 * (docs/PLAN-2026-09-BOARD-JS-SPLIT.md), Section 3.
 *
 * MODELS appears in renderTeamsStrip only inside a ...spread(), which is the
 * shape that cost the app.js split an import twice; el is called directly
 * throughout. This module is inside the plan's allowed cycle: renderAll
 * comes from board.js and renderPreview from preview.js, both read inside a
 * function body and never while this module loads.
 */
import { modelDisplayLabel, pickerModels } from './catalog.js';
import { TEAM_DEFAULTS, makeTeam } from './teams.js';
import { el } from './util.js';
import { currentFocusKey, restoreFocus } from './focus.js';
import { defaultEffortFor, modelById, state } from './state.js';
import { isOverridden, keepWarning } from './warnings.js';
import { renderPreview } from './preview.js';
import { renderAll } from './board.js';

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
      ...pickerModels(currentReviewModel).map((m) => el('option', {
        value: m.id,
        selected: currentReviewModel === m.id ? true : undefined,
        text: modelDisplayLabel(m),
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
      ...pickerModels(currentJudgeModel).map((m) => el('option', {
        value: m.id,
        selected: currentJudgeModel === m.id ? true : undefined,
        text: modelDisplayLabel(m),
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
