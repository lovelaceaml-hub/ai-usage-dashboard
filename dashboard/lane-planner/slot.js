// @ts-check
/**
 * Lane Planner slot rendering: one writer/critic/researcher slot with its
 * model and effort controls, the nested reviewer and read-only completion
 * reviewer blocks, the owned-paths and write-status helpers the write
 * dialog reads, and the two lane helpers the columns use. Moved verbatim
 * from board.js by the board.js split
 * (docs/PLAN-2026-09-BOARD-JS-SPLIT.md), Section 2.
 *
 * The "Rendering: a single slot" header below came with this block from
 * board.js, where it sat above wireDropTarget (now in tray.js) rather than
 * above the block it describes. laneIdForSlot and removeLastRemovableSlot
 * are called only by columns.js, but they keep to this module by the
 * plan's placement judgment, and the "Rendering: board" header that
 * physically preceded them stayed in board.js with the columns.
 *
 * This module is inside the plan's allowed cycle: renderAll comes from
 * board.js, renderPreview from preview.js, clearSelection and selectSlot
 * from selection.js, and wireDropTarget from tray.js, every one of them
 * read inside a function body and never while this module loads.
 */
import { confirmDialog } from './dialogs.js';
import { el } from './util.js';
import { defaultEffortFor, defaultTeamId, modelById, slotRegistry, state } from './state.js';
import { modelDisplayLabel, pickerModels } from './catalog.js';
import { trackRecordFor } from './rules.js';
import { renderWarningBadges } from './warnings.js';
import { clearSelection, selectSlot } from './selection.js';
import { wireDropTarget } from './tray.js';
import { renderPreview } from './preview.js';
import { renderAll } from './board.js';

// ---------------------------------------------------------------------
// Rendering: a single slot (shared by writer/critic/researcher and the
// nested reviewer / completion-reviewer sub-slots)
// ---------------------------------------------------------------------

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
    'aria-label': current ? `${labelText}: ${modelDisplayLabel(modelById(current.modelId)) || current.modelId}, press Enter to reassign` : `Empty ${labelText.toLowerCase()} drop zone, press Enter to select then choose a card`,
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
    inner.appendChild(el('div', { class: 'lp-slot__model', text: model ? modelDisplayLabel(model) : current.modelId }));
    renderTrackRecord(inner, current.modelId, current.effort, 'reviewer');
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
  const failures = (data && data.writeFailures) || [];
  if (failures.length) {
    const noun = failures.length === 1 ? '1 other file' : `${failures.length} other files`;
    return { text: `The plan file was written, but ${noun} could not be saved. Review the list below.`, tone: 'error' };
  }
  const warnings = (data && data.scriptWarnings) || [];
  const ordersSkipped = (data && data.ordersSkipped) || [];
  if (warnings.length || ordersSkipped.length) {
    return { text: 'Written, with warnings. Review them below.', tone: 'error' };
  }
  return { text: 'Written.', tone: 'ok' };
}

/** The track-record badge (Results plan, Lane 3) for the model card in a
 * writer, critic, researcher, or reviewer slot: first try % (or problems
 * found %), typical time, and dollars per finished job from the last 30
 * days of GET /api/results, or "Not enough data yet (n)" under 5 jobs.
 * Renders nothing while the results have not loaded or the API is down
 * (state.results is null), for a role with no job type, and for a
 * retired model (see trackRecordFor in rules.js). */
function renderTrackRecord(parent, modelId, effort, role) {
  const record = trackRecordFor(state.results, modelId, effort, role);
  if (!record) return;
  parent.appendChild(el('div', {
    class: 'lp-slot__record',
    'data-state': record.state,
    'data-job-type': record.jobType,
    title: record.title,
  }, [
    el('span', { class: 'lp-slot__record-label', text: 'Track record: ' }),
    el('span', { class: 'lp-slot__record-text', text: record.text }),
  ]));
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
      ? `${role} slot, ${modelDisplayLabel(modelById(slot.assigned.modelId)) || slot.assigned.modelId}, press Enter to select`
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
    el('span', { class: 'lp-slot__model', text: model ? modelDisplayLabel(model) : slot.assigned.modelId }),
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
  renderTrackRecord(container, slot.assigned.modelId, slot.assigned.effort, role);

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
      ...pickerModels(slot.assigned.fallback && slot.assigned.fallback.modelId).map((m) => el('option', {
        value: m.id,
        selected: slot.assigned.fallback && slot.assigned.fallback.modelId === m.id ? true : undefined,
        text: modelDisplayLabel(m),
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

export { laneIdForSlot, removeLastRemovableSlot, renderReadOnlyCompletionReviewerBlock, renderReviewerBlock, renderSlot };
