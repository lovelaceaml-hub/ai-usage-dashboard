// dashboard/lane-planner/dialogs.js
//
// Accessible, drivable-by-automation replacements for the native
// window.prompt / window.confirm / window.alert, built on <dialog>. Each
// export returns a Promise so a caller can `await` the result instead of
// blocking the page, and each dialog carries a focus trap (Tab/Shift+Tab
// never leaves it) and an aria-labelledby pointing at its own heading.
// Escape is handled through the platform's own "cancel" event on
// <dialog> (fired automatically when the user presses Escape on an
// open, modal dialog) rather than a hand rolled keydown check, so this
// code never races the browser's own Escape handling.
//
// No build step, no dependency: plain DOM API only (document.*,
// element.*), nothing browser-specific beyond what <dialog> itself
// needs, so the exact same code runs whether the caller is app.js in a
// real browser or a behavior test driving a hand rolled DOM stub under
// plain node (see tests/lane-planner-dialogs.test.js).
//
// This module never writes the middle dot with an em dash or an en dash
// substitute, and never emits either character anywhere in its own text
// or in any string a caller passes through it unmodified.

let idSeq = 0;
function nextId(prefix) {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
}

function makeEl(tag, attrs, children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const child of children || []) {
    if (child === null || child === undefined) continue;
    node.appendChild(child);
  }
  return node;
}

/** Every element inside `root` that a Tab-trap should stop on: buttons,
 * form fields, and anything explicitly focusable, minus whatever is
 * disabled or explicitly removed from the tab order. */
function focusableElements(root) {
  const all = root.querySelectorAll('button, input, select, textarea, [tabindex]');
  return Array.from(all).filter((el) => {
    if (el.hasAttribute('disabled')) return false;
    if (el.getAttribute('tabindex') === '-1') return false;
    return true;
  });
}

/** Keeps Tab/Shift+Tab cycling within `dialogEl`'s own focusable
 * elements: past the last one, Tab wraps to the first; before the
 * first, Shift+Tab wraps to the last; and if focus is somehow outside
 * the dialog's own focusable set entirely (should not happen once
 * showModal() has run, but a defensive fallback beats a lost focus
 * trap), either direction lands on the matching end. */
function trapTab(ev, dialogEl) {
  if (ev.key !== 'Tab') return;
  const focusables = focusableElements(dialogEl);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  const activeIndex = focusables.indexOf(active);
  if (ev.shiftKey) {
    if (activeIndex <= 0) {
      ev.preventDefault();
      last.focus();
    }
  } else if (activeIndex === -1 || activeIndex === focusables.length - 1) {
    ev.preventDefault();
    first.focus();
  }
}

/** True while any dialogs.js dialog is open. Exported so a caller can
 * have its own document-level click (or similar) handlers ignore
 * clicks that are only happening because a dialog is up - see app.js's
 * Layouts panel click-outside-to-close listener, whose 2026-09-06
 * landing review finding this exists for: without it, a click inside an
 * open promptDialog/alertDialog gets misread as a click "outside" some
 * unrelated panel and closes it out from under the still-open dialog. */
export function isDialogOpen() {
  return !!document.querySelector('dialog[open]');
}

function buildShell(titleText) {
  // Recorded before this dialog exists, so it names whatever the page
  // actually had focused right before this call (the button the user
  // just clicked to open it, in every real case) - restoreOpenerIfFocusLost
  // below uses this as a safety net when the platform's own <dialog>
  // "return focus to whatever was previously focused" behavior cannot
  // do so itself (e.g. that element became unfocusable in the meantime).
  const opener = document.activeElement;
  const titleId = nextId('lp-dialog-title');
  const heading = makeEl('h2', { id: titleId, class: 'lp-dialog__title', text: titleText || '' });
  const dialogEl = makeEl('dialog', { class: 'lp-dialog lp-dialog--compact', 'aria-labelledby': titleId }, [heading]);
  document.body.appendChild(dialogEl);
  return { dialogEl, opener };
}

/** Closes and removes `dialogEl` from the document. Safe to call more
 * than once (a Cancel click and a subsequent native "close" event, say)
 * since dialog.close() on an already-closed <dialog> is a no-op in every
 * real implementation and this only ever removes a node still attached
 * to its parent. */
function teardown(dialogEl) {
  if (typeof dialogEl.close === 'function') {
    try { dialogEl.close(); } catch { /* already closed */ }
  }
  if (dialogEl.parentNode) dialogEl.parentNode.removeChild(dialogEl);
}

/** Safety net for 2026-09-06's landing review finding: a <dialog>
 * closed via close() is specified to restore focus to whatever was
 * previously focused when showModal() ran, but only when that element
 * is still connected to the document and focusable at close time - a
 * caller that made it unfocusable in the meantime (removed it, hid it,
 * disabled it) gets the platform's own fallback instead, which lands on
 * <body>. When that has happened, this refocuses the element dialogs.js
 * itself observed as document.activeElement when this dialog opened
 * (see buildShell), if it is still around to receive it - `.focus()` on
 * a disconnected or otherwise unfocusable element is a harmless no-op in
 * every real DOM, so no extra connectedness check is needed here. A
 * caller with a more specific recovery of its own (app.js's
 * data-focus-key based restoreFocus, run after it rebuilds the Layouts
 * menu) runs after this and is free to move focus again. */
function restoreOpenerIfFocusLost(opener) {
  if (document.activeElement === document.body && opener && typeof opener.focus === 'function') {
    opener.focus();
  }
}

/**
 * Shows a modal dialog with one text field and asks for a value, in
 * place of window.prompt(). Resolves with the trimmed string the user
 * submitted, or `null` on Cancel or Escape - matching window.prompt's
 * own null-on-cancel contract so a caller's `if (!name) return;` guard
 * keeps working unchanged. (There is no backdrop-dismiss path: a
 * modal <dialog> does not close itself on an outside click unless a
 * caller wires that up, and this module does not.)
 *
 * `pattern` (a plain regex source, no anchors or flags) is applied on
 * submit only, never live on every keystroke: an invalid value shows
 * `help` as an inline error instead of resolving, and the dialog stays
 * open for another try. `help`, when given, is also shown as a static
 * hint under the field before the first submit attempt.
 */
export function promptDialog({ title, label, pattern, help, initialValue } = {}) {
  return new Promise((resolve) => {
    const { dialogEl, opener } = buildShell(title || 'Enter a value');
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      teardown(dialogEl);
      restoreOpenerIfFocusLost(opener);
      resolve(value);
    };

    const fieldId = nextId('lp-dialog-field');
    const errorId = nextId('lp-dialog-error');
    const input = makeEl('input', {
      type: 'text',
      id: fieldId,
      value: initialValue || '',
      'aria-describedby': errorId,
    });
    const errorEl = makeEl('p', { class: 'lp-field__error', id: errorId, role: 'alert', hidden: true });

    const fieldChildren = [makeEl('label', { for: fieldId, text: label || '' }), input];
    if (help) fieldChildren.push(makeEl('p', { class: 'lp-field__hint', text: help }));
    fieldChildren.push(errorEl);
    const field = makeEl('div', { class: 'lp-field' }, fieldChildren);

    const cancelBtn = makeEl('button', {
      type: 'button',
      class: 'lp-btn',
      text: 'Cancel',
      onclick: () => settle(null),
    });
    const okBtn = makeEl('button', {
      type: 'submit',
      class: 'lp-btn lp-btn--primary',
      text: 'OK',
    });
    const actions = makeEl('div', { class: 'lp-dialog__footer' }, [cancelBtn, okBtn]);

    const form = makeEl('form', {
      method: 'dialog',
      onsubmit: (ev) => {
        ev.preventDefault();
        const value = input.value.trim();
        if (pattern && !new RegExp(`^(?:${pattern})$`).test(value)) {
          errorEl.textContent = help || 'That value is not valid.';
          errorEl.removeAttribute('hidden');
          input.setAttribute('aria-invalid', 'true');
          input.focus();
          return;
        }
        settle(value);
      },
    }, [field, actions]);

    dialogEl.appendChild(form);
    dialogEl.addEventListener('cancel', (ev) => { ev.preventDefault(); settle(null); });
    dialogEl.addEventListener('keydown', (ev) => trapTab(ev, dialogEl));
    dialogEl.showModal();
    input.focus();
  });
}

/**
 * Shows a modal Yes/No dialog, in place of window.confirm(). Resolves
 * `true` when Confirm is clicked, `false` on Cancel or Escape - matching
 * window.confirm's boolean contract. (No backdrop-dismiss path; see
 * promptDialog's own doc comment.)
 */
export function confirmDialog({ title, message, confirmLabel } = {}) {
  return new Promise((resolve) => {
    const { dialogEl, opener } = buildShell(title || 'Confirm');
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      teardown(dialogEl);
      restoreOpenerIfFocusLost(opener);
      resolve(value);
    };

    const messageEl = makeEl('p', { class: 'lp-dialog__message', text: message || '' });
    const cancelBtn = makeEl('button', {
      type: 'button',
      class: 'lp-btn',
      text: 'Cancel',
      onclick: () => settle(false),
    });
    const confirmBtn = makeEl('button', {
      type: 'button',
      class: 'lp-btn lp-btn--primary',
      text: confirmLabel || 'Confirm',
      onclick: () => settle(true),
    });
    const actions = makeEl('div', { class: 'lp-dialog__footer' }, [cancelBtn, confirmBtn]);

    dialogEl.appendChild(messageEl);
    dialogEl.appendChild(actions);
    dialogEl.addEventListener('cancel', (ev) => { ev.preventDefault(); settle(false); });
    dialogEl.addEventListener('keydown', (ev) => trapTab(ev, dialogEl));
    dialogEl.showModal();
    confirmBtn.focus();
  });
}

/**
 * Shows a modal single-button notice, in place of window.alert().
 * Resolves once the dialog is dismissed (OK or Escape) - there is
 * nothing to cancel, so unlike the other two this always resolves the
 * same way (no value). (No backdrop-dismiss path; see promptDialog's
 * own doc comment.)
 */
export function alertDialog({ title, message } = {}) {
  return new Promise((resolve) => {
    const { dialogEl, opener } = buildShell(title || 'Notice');
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      teardown(dialogEl);
      restoreOpenerIfFocusLost(opener);
      resolve();
    };

    const messageEl = makeEl('p', { class: 'lp-dialog__message', text: message || '' });
    const okBtn = makeEl('button', {
      type: 'button',
      class: 'lp-btn lp-btn--primary',
      text: 'OK',
      onclick: () => settle(),
    });
    const actions = makeEl('div', { class: 'lp-dialog__footer' }, [okBtn]);

    dialogEl.appendChild(messageEl);
    dialogEl.appendChild(actions);
    dialogEl.addEventListener('cancel', (ev) => { ev.preventDefault(); settle(); });
    dialogEl.addEventListener('keydown', (ev) => trapTab(ev, dialogEl));
    dialogEl.showModal();
    okBtn.focus();
  });
}
