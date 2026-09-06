// @ts-check
// Behavior tests for dashboard/lane-planner/dialogs.js (decision 4: drive
// the real module, not source-text regexes). dialogs.js builds and
// manipulates a real <dialog> element tree, so this file's DOM stub -
// unlike lane-planner-page.test.js's always-empty stub - actually
// implements element creation, attributes, event dispatch, and focus
// tracking: just enough of the real DOM contract for dialogs.js's own
// createElement/appendChild/addEventListener/showModal/close/focus calls
// to behave the way a real browser would. No new dependency: plain
// object-oriented JS only, self-contained in this one file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIALOGS_JS_PATH = path.join(ROOT, 'dashboard/lane-planner/dialogs.js');
const DIALOGS_URL = pathToFileURL(DIALOGS_JS_PATH).href;

// ---------------------------------------------------------------------
// Minimal working DOM: real element tree, real attributes, real event
// dispatch (with bubbling and stopPropagation), real focus tracking.
// Selector support is intentionally partial - single-token compound
// selectors (tag + .class* + [attr]* / [attr="value"]*) and comma-
// separated OR lists, which is exactly what dialogs.js's own
// querySelectorAll('button, input, select, textarea, [tabindex]') and
// [disabled]/[tabindex="-1"] filtering need.
// ---------------------------------------------------------------------

class FakeEvent {
  constructor(type, opts = {}) {
    this.type = type;
    this.key = opts.key;
    this.shiftKey = !!opts.shiftKey;
    this.target = null;
    this.currentTarget = null;
    this._defaultPrevented = false;
    this._propagationStopped = false;
  }
  preventDefault() { this._defaultPrevented = true; }
  stopPropagation() { this._propagationStopped = true; }
  get defaultPrevented() { return this._defaultPrevented; }
}

let nodeSeq = 0;
class FakeNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
    this._nid = (nodeSeq += 1);
  }
}
class FakeTextNode extends FakeNode {
  constructor(text) { super(3); this.textContent = String(text ?? ''); }
}

function splitTopLevelCommas(sel) {
  return sel.split(',').map((s) => s.trim()).filter(Boolean);
}
function matchesSimpleToken(el, token) {
  const m = /^([a-zA-Z][\w-]*)?((?:\.[\w-]+|\[[^\]]+\])*)$/.exec(token);
  if (!m) return false;
  const tag = m[1];
  if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
  const parts = (m[2] || '').match(/\.[\w-]+|\[[^\]]+\]/g) || [];
  for (const part of parts) {
    if (part.startsWith('.')) {
      const cls = part.slice(1);
      const classAttr = el.getAttribute('class') || '';
      if (!classAttr.split(/\s+/).filter(Boolean).includes(cls)) return false;
    } else {
      const inner = part.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq === -1) {
        if (!el.hasAttribute(inner)) return false;
      } else {
        const attr = inner.slice(0, eq);
        const val = inner.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
        if (el.getAttribute(attr) !== val) return false;
      }
    }
  }
  return true;
}
// Only the rightmost token of a whitespace descendant chain is checked
// (an approximation - dialogs.js never queries a multi-token selector).
function matchesCompound(el, selector) {
  return splitTopLevelCommas(selector).some((alt) => {
    const parts = alt.split(/\s+/).filter(Boolean);
    return parts.length > 0 && matchesSimpleToken(el, parts[parts.length - 1]);
  });
}
function collectAll(root) {
  const out = [];
  (function walk(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) { out.push(child); walk(child); }
    }
  })(root);
  return out;
}
function queryAll(root, selector) {
  return collectAll(root).filter((el) => matchesCompound(el, selector));
}

class FakeElement extends FakeNode {
  constructor(tag, doc) {
    super(1);
    this.tagName = String(tag || '').toUpperCase();
    this._doc = doc;
    this._attrs = new Map();
    this._listeners = new Map();
    this._value = '';
    this._style = {};
  }
  setAttribute(name, val) {
    const str = String(val);
    this._attrs.set(name, str);
    if (name === 'value') this._value = str;
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { return this._attrs.has(name); }
  removeAttribute(name) { this._attrs.delete(name); }
  toggleAttribute(name, force) {
    const has = this._attrs.has(name);
    const want = force === undefined ? !has : !!force;
    if (want) this.setAttribute(name, ''); else this.removeAttribute(name);
    return want;
  }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i !== -1) this.childNodes.splice(i, 1);
    node.parentNode = null;
    return node;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  set textContent(v) {
    const str = v === null || v === undefined ? '' : String(v);
    this.childNodes = str === '' ? [] : [new FakeTextNode(str)];
  }
  get textContent() {
    return this.childNodes.map((c) => (c.nodeType === 3 ? c.textContent : c.textContent || '')).join('');
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this._listeners.get(type);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i !== -1) arr.splice(i, 1);
  }
  dispatchEvent(ev) {
    ev.target = ev.target || this;
    let node = this;
    while (node) {
      ev.currentTarget = node;
      const arr = node._listeners && node._listeners.get(ev.type);
      if (arr) for (const fn of arr.slice()) fn(ev);
      if (ev._propagationStopped) break;
      node = node.parentNode;
    }
    return !ev._defaultPrevented;
  }
  focus() { if (this._doc) this._doc.activeElement = this; }
  blur() { if (this._doc && this._doc.activeElement === this) this._doc.activeElement = null; }
  get value() { return this._value; }
  set value(v) { this._value = v === undefined || v === null ? '' : String(v); this._attrs.set('value', this._value); }
  get style() { return this._style; }
  querySelectorAll(sel) { return queryAll(this, sel); }
  querySelector(sel) { return queryAll(this, sel)[0] || null; }
  // dialogs.js never calls .closest() itself, but keep it consistent
  // with the shape the rest of this repo's DOM stubs offer.
  closest(sel) {
    let n = this;
    while (n) { if (n.nodeType === 1 && matchesCompound(n, sel)) return n; n = n.parentNode; }
    return null;
  }
  showModal() { this.setAttribute('open', ''); this._modal = true; }
  show() { this.setAttribute('open', ''); }
  // Real <dialog>.close() tries to restore focus to whatever was
  // focused when showModal() ran, but only when that element is still
  // connected and focusable - otherwise the platform falls back to
  // <body>. This stub always takes that fallback path (rather than
  // trying to model real per-element focusability), which is exactly
  // the condition dialogs.js's own restoreOpenerIfFocusLost exists to
  // repair - see the "recorded opener" test below, which is the one
  // this specific behavior is for.
  close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this._modal = false;
    if (this._doc) this._doc.activeElement = this._doc.body;
    this.dispatchEvent(new FakeEvent('close'));
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement('body', this);
    this.activeElement = null;
  }
  createElement(tag) { return new FakeElement(tag, this); }
  createTextNode(t) { return new FakeTextNode(t); }
  // Every element this stub ever creates ends up appended under
  // document.body (dialogs.js only ever calls document.body.appendChild),
  // so scoping queries there covers the whole document - needed for
  // dialogs.js's own exported isDialogOpen() (document.querySelector
  // ('dialog[open]')).
  querySelectorAll(sel) { return queryAll(this.body, sel); }
  querySelector(sel) { return queryAll(this.body, sel)[0] || null; }
}

function installFakeDom() {
  const doc = new FakeDocument();
  globalThis.document = doc;
  return doc;
}

/** Simulates pressing a key on the currently focused element, dispatching
 * a real (bubbling) keydown event - exactly what dialogs.js's own
 * `dialogEl.addEventListener('keydown', ...)` tab trap listens for. */
function pressKey(doc, key, opts = {}) {
  const target = doc.activeElement || doc.body;
  const ev = new FakeEvent('keydown', { key, shiftKey: !!opts.shiftKey });
  target.dispatchEvent(ev);
  return ev;
}

async function freshDialogs() {
  installFakeDom();
  const mod = await import(`${DIALOGS_URL}?t=${Date.now()}-${Math.random()}`);
  return { doc: globalThis.document, dialogs: mod };
}

function findButtonByText(root, text) {
  return collectAll(root).find((el) => el.tagName === 'BUTTON' && el.textContent === text) || null;
}

// -------------------------------------------------------------------------

test('confirmDialog resolves true when Confirm is clicked, and appends the dialog to document.body with aria-labelledby', async () => {
  const { doc, dialogs } = await freshDialogs();
  const promise = dialogs.confirmDialog({ title: 'Remove?', message: 'Really remove it?', confirmLabel: 'Remove' });
  assert.equal(doc.body.childNodes.length, 1, 'expected the dialog to be appended to document.body');
  const dialogEl = doc.body.childNodes[0];
  assert.equal(dialogEl.tagName, 'DIALOG');
  const labelledBy = dialogEl.getAttribute('aria-labelledby');
  assert.ok(labelledBy, 'expected aria-labelledby on the dialog');
  const heading = collectAll(dialogEl).find((el) => el.getAttribute('id') === labelledBy);
  assert.ok(heading, 'expected an element whose id matches aria-labelledby');
  assert.equal(heading.textContent, 'Remove?');
  assert.ok(dialogEl.hasAttribute('open'), 'expected showModal() to mark the dialog open');

  const confirmBtn = findButtonByText(dialogEl, 'Remove');
  assert.ok(confirmBtn, 'expected a Remove button');
  confirmBtn.dispatchEvent(new FakeEvent('click'));

  const result = await promise;
  assert.equal(result, true);
  assert.ok(!dialogEl.hasAttribute('open'), 'expected the dialog to close after resolving');
  assert.equal(doc.body.childNodes.length, 0, 'expected the dialog to be removed from the document after resolving');
});

test('confirmDialog resolves false on Cancel, and false on the dialog\'s native cancel event (Escape)', async () => {
  const { dialogs } = await freshDialogs();
  const p1 = dialogs.confirmDialog({ message: 'Sure?' });
  const dialogEl1 = document.body.childNodes[0];
  findButtonByText(dialogEl1, 'Cancel').dispatchEvent(new FakeEvent('click'));
  assert.equal(await p1, false);

  const p2 = dialogs.confirmDialog({ message: 'Sure?' });
  const dialogEl2 = document.body.childNodes[0];
  const cancelEvent = new FakeEvent('cancel');
  dialogEl2.dispatchEvent(cancelEvent);
  assert.equal(await p2, false);
  assert.ok(cancelEvent.defaultPrevented, 'expected the dialog\'s own cancel handler to preventDefault');
});

test('promptDialog resolves the typed value on submit, and null on Cancel', async () => {
  const { dialogs } = await freshDialogs();
  const p = dialogs.promptDialog({ title: 'Save as', label: 'Name', pattern: '[a-z0-9][a-z0-9-]{0,39}', help: 'lowercase, digits, hyphens' });
  const dialogEl = document.body.childNodes[0];
  const input = collectAll(dialogEl).find((el) => el.tagName === 'INPUT');
  const form = collectAll(dialogEl).find((el) => el.tagName === 'FORM');
  input.value = 'my-plan';
  form.dispatchEvent(new FakeEvent('submit'));
  assert.equal(await p, 'my-plan');

  const p2 = dialogs.promptDialog({ label: 'Name' });
  const dialogEl2 = document.body.childNodes[0];
  findButtonByText(dialogEl2, 'Cancel').dispatchEvent(new FakeEvent('click'));
  assert.equal(await p2, null);
});

test('promptDialog rejects a value that fails its pattern and keeps the dialog open for another try', async () => {
  const { dialogs } = await freshDialogs();
  const p = dialogs.promptDialog({ label: 'Name', pattern: '[a-z0-9][a-z0-9-]{0,39}', help: 'lowercase, digits, hyphens only' });
  const dialogEl = document.body.childNodes[0];
  const input = collectAll(dialogEl).find((el) => el.tagName === 'INPUT');
  const form = collectAll(dialogEl).find((el) => el.tagName === 'FORM');

  input.value = 'Not Valid!';
  form.dispatchEvent(new FakeEvent('submit'));
  assert.ok(dialogEl.hasAttribute('open'), 'an invalid value must not close/resolve the dialog');
  const errorEl = collectAll(dialogEl).find((el) => el.getAttribute('role') === 'alert');
  assert.ok(errorEl, 'expected an inline error element');
  assert.ok(!errorEl.hasAttribute('hidden'), 'expected the inline error to become visible');
  assert.equal(errorEl.textContent, 'lowercase, digits, hyphens only');

  input.value = 'valid-name';
  form.dispatchEvent(new FakeEvent('submit'));
  assert.equal(await p, 'valid-name');
});

test('alertDialog always resolves (OK click) and also resolves on the native cancel event', async () => {
  const { dialogs } = await freshDialogs();
  const p1 = dialogs.alertDialog({ title: 'Oops', message: 'That name is not valid.' });
  const dialogEl1 = document.body.childNodes[0];
  assert.equal(collectAll(dialogEl1).find((el) => el.textContent === 'That name is not valid.')?.tagName, 'P');
  findButtonByText(dialogEl1, 'OK').dispatchEvent(new FakeEvent('click'));
  assert.equal(await p1, undefined);

  const p2 = dialogs.alertDialog({ message: 'Notice' });
  document.body.childNodes[0].dispatchEvent(new FakeEvent('cancel'));
  await p2; // must resolve without throwing
});

test('every dialog keeps Tab focus trapped within its own focusable elements', async () => {
  const { doc, dialogs } = await freshDialogs();
  dialogs.confirmDialog({ message: 'Sure?' });
  const dialogEl = doc.body.childNodes[0];
  const cancelBtn = findButtonByText(dialogEl, 'Cancel');
  const confirmBtn = findButtonByText(dialogEl, 'Confirm');

  // confirmDialog focuses its Confirm button (the primary action) on open.
  assert.equal(doc.activeElement, confirmBtn);

  // Tab past the last focusable element wraps to the first.
  const tabEvent = pressKey(doc, 'Tab');
  assert.ok(tabEvent.defaultPrevented, 'expected Tab past the last element to be trapped');
  assert.equal(doc.activeElement, cancelBtn);

  // Shift+Tab before the first focusable element wraps to the last.
  const shiftTabEvent = pressKey(doc, 'Tab', { shiftKey: true });
  assert.ok(shiftTabEvent.defaultPrevented, 'expected Shift+Tab before the first element to be trapped');
  assert.equal(doc.activeElement, confirmBtn);
});

test('a disabled button is excluded from the Tab focus trap', async () => {
  const { doc, dialogs } = await freshDialogs();
  dialogs.promptDialog({ label: 'Name' });
  const dialogEl = doc.body.childNodes[0];
  const okBtn = findButtonByText(dialogEl, 'OK');
  okBtn.setAttribute('disabled', '');
  const input = collectAll(dialogEl).find((el) => el.tagName === 'INPUT');
  input.focus();
  // Tab from the (only remaining enabled) input wraps back to itself,
  // never landing on the disabled OK button.
  pressKey(doc, 'Tab');
  assert.equal(doc.activeElement, input);
  assert.ok(!doc.activeElement.hasAttribute('disabled'));
});

test('after close, if the native focus restore left focus on body, dialogs.js refocuses the recorded opener', async () => {
  const { doc, dialogs } = await freshDialogs();
  const opener = doc.createElement('button');
  doc.body.appendChild(opener);
  opener.focus();
  assert.equal(doc.activeElement, opener);

  const p = dialogs.confirmDialog({ message: 'Sure?' });
  const dialogEl = doc.body.childNodes.find((n) => n.tagName === 'DIALOG');
  assert.ok(dialogEl, 'expected the dialog to be appended to document.body');
  findButtonByText(dialogEl, 'Cancel').dispatchEvent(new FakeEvent('click'));
  assert.equal(await p, false);

  // This stub's close() always drops focus to <body> (simulating a
  // browser whose native previously-focused-element restore failed);
  // dialogs.js's own restoreOpenerIfFocusLost safety net must notice
  // and refocus the element it recorded as document.activeElement when
  // the dialog opened (2026-09-06 landing review finding, item 3).
  assert.equal(doc.activeElement, opener);
});

test('isDialogOpen reflects whether a dialogs.js dialog is currently open', async () => {
  const { doc, dialogs } = await freshDialogs();
  assert.equal(dialogs.isDialogOpen(), false);
  const p = dialogs.alertDialog({ message: 'Notice' });
  assert.equal(dialogs.isDialogOpen(), true);
  const dialogEl = doc.body.childNodes.find((n) => n.tagName === 'DIALOG');
  findButtonByText(dialogEl, 'OK').dispatchEvent(new FakeEvent('click'));
  await p;
  assert.equal(dialogs.isDialogOpen(), false);
});
