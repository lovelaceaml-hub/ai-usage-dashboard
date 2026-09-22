// @ts-check
/**
 * Lane Planner board: card and slot selection, slot lookup, assignment and
 * fallback, the model tray with its mouse and touch drag, one slot's
 * rendering, the columns and teams strip, the view and chart-mode toggles,
 * and render()/renderAll(). Moved verbatim from app.js by the app.js split
 * (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md), which keeps these four ranges
 * in one module because they call each other in both directions.
 *
 * chartInstance and chartMode stay in app.js with the chart mounting, so
 * applyChartMode writes the mode through setChartMode (allowlisted
 * substitution 2). This module is inside the plan's one allowed cycle and
 * must not read an app.js or warnings.js binding while it loads, only
 * inside a function.
 */
import { MODELS, DEFAULTS } from './catalog.js';
import { checkLayout } from './rules.js';
import * as generatorMod from './generator.js';
import { confirmDialog } from './dialogs.js';
import { TEAM_DEFAULTS, makeTeam } from './teams.js';
import { announce, el } from './util.js';
import { currentFocusKey, restoreFocus } from './focus.js';
import { coordinatorModels, defaultEffortFor, defaultIntegrationTeamId, defaultTeamId, makeSlot, modelById, nonCoordinatorModels, slotRegistry, state } from './state.js';
import { buildLayout, toApiLayout } from './layout.js';
import { isOverridden, keepWarning, renderWarningBadges, stableSlotUidForWireSlotId } from './warnings.js';
import { poolBadgeInfo, restartCountdownTick, setCountdownNodeRefs } from './pool-badges.js';
import { chartInstance, chartMode, setChartMode } from './app.js';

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
  setCountdownNodeRefs(freshCountdownRefs);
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

export { assignToSlot, clearSelection, defaultFallbackFor, findSlot, initChartMode, removeLastRemovableSlot, renderAll, renderPreview };
