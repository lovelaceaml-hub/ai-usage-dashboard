// @ts-check
/**
 * Lane Planner board columns: renderColumn, the critic/writer/researcher
 * column with its slot stepper, and renderIntegrationColumn, the integration
 * lane with its reviewer blocks. Moved verbatim from board.js by the
 * board.js split (docs/PLAN-2026-09-BOARD-JS-SPLIT.md), Section 3.
 *
 * The "Rendering: board (columns + integration)" header came here with
 * renderColumn. Section 2 deliberately left it in board.js rather than
 * carrying it into slot.js with laneIdForSlot, which physically followed it,
 * because it describes the columns. This module is inside the plan's allowed
 * cycle: renderAll comes from board.js, renderPreview from preview.js and
 * five helpers from slot.js, all of which import back into the cycle. Every
 * one of those is read inside a function body, never while this module
 * loads.
 */
import { el } from './util.js';
import { defaultIntegrationTeamId, makeSlot, modelById, state } from './state.js';
import { modelDisplayLabel, pickerModels } from './catalog.js';
import { renderWarningBadges } from './warnings.js';
import { laneIdForSlot, removeLastRemovableSlot, renderReadOnlyCompletionReviewerBlock, renderReviewerBlock, renderSlot } from './slot.js';
import { renderPreview } from './preview.js';
import { renderAll } from './board.js';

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
      }, pickerModels(state.coordinatorModelId, 'coordinator').map((m) => el('option', { value: m.id, selected: m.id === state.coordinatorModelId ? true : undefined, text: modelDisplayLabel(m) }))),
    ]),
    el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Model (fixed to coordinator)' }),
      el('span', { class: 'lp-slot__model', text: coordModel ? modelDisplayLabel(coordModel) : state.coordinatorModelId }),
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

export { renderColumn, renderIntegrationColumn };
