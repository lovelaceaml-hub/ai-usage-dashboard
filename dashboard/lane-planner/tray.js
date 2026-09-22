// @ts-check
/**
 * Lane Planner model tray: the draggable model cards, the pointer-event
 * touch drag fallback with its floating ghost, and wireDropTarget, which
 * makes any node a drop target for a dragged card. Moved verbatim from
 * board.js by the board.js split (docs/PLAN-2026-09-BOARD-JS-SPLIT.md),
 * Section 2.
 *
 * wireDropTarget sat under the "Rendering: a single slot" header in
 * board.js, but it is the tray's drop wiring and its only tie to that
 * header was physical adjacency, so the header stayed with the slot block
 * (slot.js) and the function came here. This module is inside the plan's
 * allowed cycle: renderAll comes from board.js, which imports this module
 * back, and clearSelection and selectCard come from selection.js, which
 * also imports board.js. Every one of those is read inside a function
 * body, never while this module loads.
 */
import { MODELS } from './catalog.js';
import { el } from './util.js';
import { currentFocusKey, restoreFocus } from './focus.js';
import { modelById, state } from './state.js';
import { poolBadgeInfo, setCountdownNodeRefs } from './pool-badges.js';
import { assignToSlot } from './assign.js';
import { clearSelection, selectCard } from './selection.js';
import { renderAll } from './board.js';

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

export { renderTray, wireDropTarget };
