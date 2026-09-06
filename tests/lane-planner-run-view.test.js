// @ts-check
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KNOWN_STATES,
  STATE_STYLES,
  stateStyle,
  formatRunTreePath,
  getDefaultRunTreePath,
  buildLaneCard,
  buildLaneStrip,
  buildLogsSection,
  buildBoardLink,
  mountRunView,
} from '../dashboard/lane-planner/run-view.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUN_VIEW_JS_PATH = path.resolve(__dirname, '..', 'dashboard', 'lane-planner', 'run-view.js');
const RUN_VIEW_SOURCE = fs.readFileSync(RUN_VIEW_JS_PATH, 'utf8');

// Unicode escapes to ensure no literal glyphs in test file:
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

// ---------------------------------------------------------------------------
// Minimal fake DOM (createElement / appendChild / textContent / classList /
// dataset / addEventListener / querySelector by #id or .class or tag name).
// Enough surface for run-view.js's DOM-building code, nothing more.
// ---------------------------------------------------------------------------

function classListFor(el) {
  return {
    add(...names) {
      const set = new Set((el.className || '').split(/\s+/).filter(Boolean));
      names.forEach((n) => set.add(n));
      el.className = Array.from(set).join(' ');
    },
    remove(...names) {
      const set = new Set((el.className || '').split(/\s+/).filter(Boolean));
      names.forEach((n) => set.delete(n));
      el.className = Array.from(set).join(' ');
    },
    contains(name) {
      return (el.className || '').split(/\s+/).includes(name);
    },
  };
}

function matchesSelector(el, selector) {
  if (selector.startsWith('#')) return el.id === selector.slice(1);
  if (selector.startsWith('.')) return (el.className || '').split(/\s+/).includes(selector.slice(1));
  if (selector.startsWith('[role="alert"]')) return el.getAttribute && el.getAttribute('role') === 'alert';
  return String(el.tagName || '').toLowerCase() === selector.toLowerCase();
}

function findDescendant(node, selector) {
  for (const child of node.children) {
    if (matchesSelector(child, selector)) return child;
    const found = findDescendant(child, selector);
    if (found) return found;
  }
  return null;
}

function findAllDescendants(node, selector, out = []) {
  for (const child of node.children) {
    if (matchesSelector(child, selector)) out.push(child);
    findAllDescendants(child, selector, out);
  }
  return out;
}

class FakeElement {
  constructor(ownerDocument, tagName) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.className = '';
    this.id = '';
    this.value = '';
    this.hidden = false;
    this._text = '';
    this._listeners = {};
  }

  get classList() {
    return classListFor(this);
  }

  setAttribute(name, val) {
    this.attributes[name] = String(val);
    if (name === 'id') this.id = String(val);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  get firstChild() {
    return this.children[0] || null;
  }

  set textContent(val) {
    this._text = val == null ? '' : String(val);
    this.children = [];
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => (c.textContent !== undefined ? c.textContent : '')).join('');
  }

  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }

  removeEventListener(type, fn) {
    if (!this._listeners[type]) return;
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn);
  }

  trigger(type, evt = {}) {
    for (const fn of this._listeners[type] || []) fn(evt);
  }

  querySelector(selector) {
    return findDescendant(this, selector);
  }

  querySelectorAll(selector) {
    return findAllDescendants(this, selector);
  }
}

class FakeDocument {
  constructor() {
    this.head = new FakeElement(this, 'head');
    this.body = new FakeElement(this, 'body');
    this.hidden = false;
  }

  createElement(tag) {
    return new FakeElement(this, String(tag || 'div').toLowerCase());
  }

  getElementById(id) {
    return findDescendant(this.head, `#${id}`) || findDescendant(this.body, `#${id}`);
  }
}

function makeContainer() {
  const doc = new FakeDocument();
  const container = doc.createElement('section');
  doc.body.appendChild(container);
  return { doc, container };
}

// ---------------------------------------------------------------------------
// Pure, DOM-free helpers
// ---------------------------------------------------------------------------

test('formatting helpers: stateStyle returns styles for all known states and unknown fallback', () => {
  for (const st of KNOWN_STATES) {
    const s = stateStyle(st);
    assert.ok(s.bg, `missing bg for ${st}`);
    assert.ok(s.text, `missing text for ${st}`);
    assert.ok(s.border, `missing border for ${st}`);
  }
  const fallback = stateStyle('completely-unrecognized-state');
  assert.deepStrictEqual(fallback, STATE_STYLES.unknown);
});

test('formatting helpers: formatRunTreePath constructs targetDocsDir/runs/planId', () => {
  assert.strictEqual(formatRunTreePath('/Users/anthony/Projects/docs', '2026-09-06-plan'), '/Users/anthony/Projects/docs/runs/2026-09-06-plan');
  assert.strictEqual(formatRunTreePath('/Users/anthony/Projects/docs/', '2026-09-06-plan'), '/Users/anthony/Projects/docs/runs/2026-09-06-plan');
  assert.strictEqual(formatRunTreePath('', '2026-09-06-plan'), 'runs/2026-09-06-plan');
  assert.strictEqual(formatRunTreePath('/Users/anthony/Projects/docs', ''), '/Users/anthony/Projects/docs');
});

test('getDefaultRunTreePath: empty when the doc has no plan-id-input value', () => {
  const { doc } = makeContainer();
  assert.strictEqual(getDefaultRunTreePath(doc), '');
});

test('getDefaultRunTreePath: builds targetDocsDir/runs/planId from page inputs', () => {
  const { doc } = makeContainer();
  const dirSelect = doc.createElement('select');
  dirSelect.id = 'target-dir-select';
  dirSelect.value = '/Users/anthony/Projects/docs';
  doc.body.appendChild(dirSelect);
  const idInput = doc.createElement('input');
  idInput.id = 'plan-id-input';
  idInput.value = '2026-09-06-lane-planner-wave2';
  doc.body.appendChild(idInput);

  assert.strictEqual(
    getDefaultRunTreePath(doc),
    '/Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2'
  );
});

// ---------------------------------------------------------------------------
// DOM-builder functions (against the fake DOM)
// ---------------------------------------------------------------------------

test('buildLaneCard: renders id, title, state, model, review, and updated as textContent', () => {
  const { doc } = makeContainer();
  const card = buildLaneCard(doc, {
    id: 'L1',
    title: 'Writer lane',
    state: 'running',
    model: 'gemini-3.8-flash',
    review: 'pending',
    updated: '2026-09-06T05:00:00Z',
  });
  assert.strictEqual(card.dataset.laneId, 'L1');
  assert.strictEqual(card.getAttribute('tabindex'), '0');
  assert.ok(card.textContent.includes('Writer lane'));
  assert.ok(card.textContent.includes('running'));
  assert.ok(card.textContent.includes('gemini-3.8-flash'));
  assert.ok(card.textContent.includes('pending'));
  assert.ok(card.textContent.includes('2026-09-06T05:00:00Z'));
});

test('buildLaneCard: includes warning text when present', () => {
  const { doc } = makeContainer();
  const card = buildLaneCard(doc, { id: 'L2', title: '', state: 'unknown', warning: 'malformed front matter' });
  assert.ok(card.textContent.includes('malformed front matter'));
});

test('buildLaneCard: a script tag in the lane title renders as inert text, never as a <script> element', () => {
  const { doc } = makeContainer();
  const malicious = '<script>window.__pwned = true;</script>';
  const card = buildLaneCard(doc, { id: 'L3', title: malicious, state: 'running' });

  // Renders verbatim as text somewhere in the card...
  assert.ok(card.textContent.includes(malicious), 'malicious title text is present verbatim');
  // ...and never becomes an actual element of its own (no injected node).
  const scriptEls = findAllDescendants(card, 'script');
  assert.strictEqual(scriptEls.length, 0, 'no <script> element was created from the title');
});

test('buildLaneStrip: handles empty and populated lists', () => {
  const { doc } = makeContainer();
  const empty = buildLaneStrip(doc, []);
  assert.ok(empty.textContent.includes('No lanes found'));

  const populated = buildLaneStrip(doc, [
    { id: 'L1', state: 'running' },
    { id: 'L2', state: 'landed' },
  ]);
  assert.strictEqual(populated.getAttribute('role'), 'list');
  const cards = findAllDescendants(populated, 'article');
  assert.strictEqual(cards.length, 2);
  assert.strictEqual(cards[0].dataset.laneId, 'L1');
  assert.strictEqual(cards[1].dataset.laneId, 'L2');
});

test('buildLogsSection: renders the last 10 log titles, newest first', () => {
  const { doc } = makeContainer();
  const empty = buildLogsSection(doc, []);
  assert.ok(empty.textContent.includes('No log entries found'));

  const logs = [];
  for (let i = 1; i <= 15; i++) {
    logs.push({
      file: `2026-09-06T05-${String(i).padStart(2, '0')}Z-L1-step-${i}.md`,
      stamp: `2026-09-06T05-${String(i).padStart(2, '0')}Z`,
      laneId: 'L1',
      title: `step-${i}`,
    });
  }

  const section = buildLogsSection(doc, logs);
  const items = findAllDescendants(section, 'li');
  assert.strictEqual(items.length, 10);
  assert.ok(items[0].textContent.includes('step-15'), 'newest first');
  assert.ok(items[9].textContent.includes('step-6'));
  assert.ok(!section.textContent.includes('step-5'));
});

test('buildBoardLink: creates a clickable link only for an https URL', () => {
  const { doc } = makeContainer();

  const none = buildBoardLink(doc, null);
  assert.ok(none.textContent.includes('Not published'));
  assert.strictEqual(findAllDescendants(none, 'a').length, 0);

  const httpsBoard = buildBoardLink(doc, 'https://claude.ai/code/artifact/test-board-123');
  const links = findAllDescendants(httpsBoard, 'a');
  assert.strictEqual(links.length, 1);
  assert.strictEqual(links[0].href, 'https://claude.ai/code/artifact/test-board-123');
  assert.strictEqual(links[0].target, '_blank');

  const httpBoard = buildBoardLink(doc, 'http://example.com/insecure');
  assert.strictEqual(findAllDescendants(httpBoard, 'a').length, 0, 'plain http is never a clickable link');
  assert.ok(httpBoard.textContent.includes('http://example.com/insecure'), 'shown as plain text instead');
});

// ---------------------------------------------------------------------------
// mountRunView behavior on the fake DOM
// ---------------------------------------------------------------------------

test('mountRunView: initializes with defaultRunTreePath and fetches run data', async () => {
  const { container } = makeContainer();
  const fetchedUrls = [];

  const fakeFetchJson = async (url) => {
    fetchedUrls.push(url);
    return {
      runTreePath: '/Users/anthony/Projects/docs/runs/my-plan',
      board: 'https://claude.ai/code/artifact/my-board',
      lanes: [{ id: 'L1', title: 'Task 1', state: 'landed', model: 'gemini-3.8-flash' }],
      logs: [{ file: '2026-09-06-L1-init.md', title: 'init' }],
    };
  };

  const instance = mountRunView(container, {
    defaultRunTreePath: '/Users/anthony/Projects/docs/runs/my-plan',
    fetchJson: fakeFetchJson,
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.strictEqual(fetchedUrls.length, 1);
  assert.ok(fetchedUrls[0].includes(encodeURIComponent('/Users/anthony/Projects/docs/runs/my-plan')));
  assert.ok(container.textContent.includes('Task 1'), 'renders lane Task 1');
  assert.ok(container.textContent.includes('landed'), 'renders state landed');
  assert.ok(container.textContent.includes('my-board'), 'renders board url');
  assert.ok(container.textContent.includes('init'), 'renders log title');
  assert.strictEqual(instance.getPath(), '/Users/anthony/Projects/docs/runs/my-plan');

  instance.unmount();
  assert.strictEqual(container.children.length, 0);
});

test('mountRunView: defaultRunTreePath of null falls back to getDefaultRunTreePath', async () => {
  const { doc, container } = makeContainer();
  const idInput = doc.createElement('input');
  idInput.id = 'plan-id-input';
  idInput.value = 'fallback-plan';
  doc.body.appendChild(idInput);

  const instance = mountRunView(container, {
    defaultRunTreePath: null,
    fetchJson: async () => ({ lanes: [], logs: [], board: null }),
    autoRefreshIntervalMs: 0,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.strictEqual(instance.getPath(), '/Users/anthony/Projects/docs/runs/fallback-plan');
  instance.unmount();
});

test('mountRunView: clicking refresh re-fetches and updates the rendered content', async () => {
  const { container } = makeContainer();
  let callCount = 0;

  const fakeFetchJson = async () => {
    callCount += 1;
    return {
      runTreePath: '/Users/anthony/Projects/docs/runs/test-plan',
      board: null,
      lanes: [{ id: 'L1', title: `Run #${callCount}`, state: 'running' }],
      logs: [],
    };
  };

  const instance = mountRunView(container, {
    defaultRunTreePath: '/Users/anthony/Projects/docs/runs/test-plan',
    fetchJson: fakeFetchJson,
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.strictEqual(callCount, 1);
  assert.ok(container.textContent.includes('Run #1'));

  const btn = container.querySelector('#run-view-refresh-btn');
  assert.ok(btn, 'refresh button is reachable by id');
  btn.trigger('click');

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.strictEqual(callCount, 2);
  assert.ok(container.textContent.includes('Run #2'));

  instance.unmount();
});

test('mountRunView: handles fetch error gracefully and shows an alert', async () => {
  const { container } = makeContainer();

  const failingFetchJson = async () => {
    throw new Error('run tree has no lanes directory');
  };

  const instance = mountRunView(container, {
    defaultRunTreePath: '/Users/anthony/Projects/docs/runs/missing',
    fetchJson: failingFetchJson,
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  const alertEl = findDescendant(container, '.lp-run-view__error');
  assert.ok(alertEl, 'error alert element rendered');
  assert.strictEqual(alertEl.getAttribute('role'), 'alert');
  assert.strictEqual(alertEl.hidden, false);
  assert.ok(alertEl.textContent.includes('run tree has no lanes directory'), 'error message displayed');

  instance.unmount();
});

test('mountRunView: the first automatic load renders a quiet empty state (no alert) on a 404', async () => {
  const { container } = makeContainer();

  const notFound = async () => {
    const err = new Error('run tree has no lanes directory');
    err.status = 404;
    throw err;
  };

  const instance = mountRunView(container, {
    defaultRunTreePath: '/Users/anthony/Projects/docs/runs/unwritten-plan',
    fetchJson: notFound,
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));

  const alertEl = findDescendant(container, '[role="alert"]');
  assert.ok(alertEl, 'the alert element always exists in the shell');
  assert.strictEqual(alertEl.hidden, true, 'the role=alert box must stay hidden on the first automatic 404');
  assert.ok(
    container.textContent.includes('No run tree yet at /Users/anthony/Projects/docs/runs/unwritten-plan'),
    'expected the neutral empty-state message naming the path'
  );
  assert.ok(container.textContent.includes('press Refresh'), 'expected the empty state to point at Refresh');

  instance.unmount();
});

test('mountRunView: a user-initiated refresh (button click) still alerts on a 404', async () => {
  const { container } = makeContainer();
  let callCount = 0;

  const fetchJson = async () => {
    callCount += 1;
    if (callCount === 1) {
      return { lanes: [{ id: 'L1', title: 'Task 1', state: 'running' }], logs: [], board: null };
    }
    const err = new Error('run tree has no lanes directory');
    err.status = 404;
    throw err;
  };

  const instance = mountRunView(container, {
    defaultRunTreePath: '/Users/anthony/Projects/docs/runs/plan-then-missing',
    fetchJson,
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(container.textContent.includes('Task 1'), 'first (initial) load succeeded');

  const btn = container.querySelector('#run-view-refresh-btn');
  btn.trigger('click');
  await new Promise((resolve) => setTimeout(resolve, 10));

  const alertEl = findDescendant(container, '.lp-run-view__error');
  assert.ok(alertEl, 'error alert element rendered for a user-initiated refresh failure');
  assert.strictEqual(alertEl.hidden, false, 'a button-triggered 404 must still show the alert');
  assert.ok(alertEl.textContent.includes('run tree has no lanes directory'));

  instance.unmount();
});

test('mountRunView: a malicious lane title from fetched data renders as text, not as an element', async () => {
  const { container } = makeContainer();
  const malicious = '<img src=x onerror=alert(1)>';

  const instance = mountRunView(container, {
    defaultRunTreePath: '/Users/anthony/Projects/docs/runs/xss-plan',
    fetchJson: async () => ({
      lanes: [{ id: 'L1', title: malicious, state: 'running' }],
      logs: [],
      board: null,
    }),
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(container.textContent.includes(malicious), 'malicious title renders verbatim as text');
  assert.strictEqual(findAllDescendants(container, 'img').length, 0, 'no <img> element was created from the title');

  instance.unmount();
});

test('accessibility: input, button, and error STYLES rules use shared theme tokens, not hard-coded colors', () => {
  const inputBlock = RUN_VIEW_SOURCE.match(/\.lp-run-view__input\s*\{[^}]*\}/);
  const btnBlock = RUN_VIEW_SOURCE.match(/\.lp-run-btn\s*\{[^}]*\}/);
  const errorBlock = RUN_VIEW_SOURCE.match(/\.lp-run-view__error\s*\{[^}]*\}/);
  assert.ok(inputBlock, 'expected a .lp-run-view__input rule in STYLES');
  assert.ok(btnBlock, 'expected a .lp-run-btn rule in STYLES');
  assert.ok(errorBlock, 'expected a .lp-run-view__error rule in STYLES');

  for (const [name, match] of [['input', inputBlock], ['button', btnBlock], ['error', errorBlock]]) {
    const block = match[0];
    assert.match(block, /background:\s*var\(--[\w-]+\)/, `${name} rule must set background from a var(--token)`);
    assert.match(block, /\bcolor:\s*var\(--[\w-]+\)/, `${name} rule must set color from a var(--token)`);
    assert.ok(!/#[0-9A-Fa-f]{3,8}\b/.test(block), `${name} rule must not hard-code a hex color`);
  }

  // Finding M-A, 2026-09-06 completion review: .lp-run-card__warning's
  // own color was a plain #B23B3B - the light theme's own --danger
  // value hard-coded, so it read at 3.04:1 against a dark page instead
  // of following the theme like the error box's `color: var(--danger)`
  // does. Rather than re-litigating that one rule by name whenever a
  // future rule adds the same mistake, this scans the entire STYLES
  // template literal (not just the three rules named above) for any
  // hex color literal at all, in any color-ish declaration.
  const stylesMatch = RUN_VIEW_SOURCE.match(/const STYLES = `([\s\S]*?)`;/);
  assert.ok(stylesMatch, 'expected a STYLES template literal in run-view.js');
  const colorDeclarations =
    stylesMatch[1].match(/(?:^|[;{])\s*(?:color|background|border(?:-color)?)\s*:[^;}]*/gi) || [];
  for (const declaration of colorDeclarations) {
    assert.ok(
      !/#[0-9A-Fa-f]{3,8}\b/.test(declaration),
      `STYLES must not hard-code a hex color: "${declaration.trim()}"`
    );
  }
});

test('accessibility: .lp-run-view__board-link sets an explicit color and text-decoration from a shared theme token (round 4 finding M3)', () => {
  // Round 4 completion review finding M3: this rule used to set
  // word-break only, so the link fell through to the page's plain
  // `a { color: var(--accent); }` (style.css), which measures 3.66:1
  // against the light --surface - below the 4.5:1 normal-text minimum
  // (WCAG AA). --ink-muted (the same token .lp-back-link's own link
  // text already uses, which measures 5:1 there) clears 4.5:1 in both
  // themes: 5.63:1 against the light --surface, 7.11:1 against the dark
  // one (computed with the standard relative-luminance/contrast-ratio
  // formulas, WCAG 2.x). This asserts the rule names a var(--token) for
  // both color and text-decoration, rather than only the generic
  // no-hard-coded-hex-anywhere scan above, which would pass even if
  // this rule still set no color at all.
  const linkBlock = RUN_VIEW_SOURCE.match(/\.lp-run-view__board-link\s*\{[^}]*\}/);
  assert.ok(linkBlock, 'expected a .lp-run-view__board-link rule in STYLES');
  const block = linkBlock[0];
  assert.match(block, /\bcolor:\s*var\(--ink-muted\)/, 'expected .lp-run-view__board-link to set color from the --ink-muted token');
  assert.match(block, /\btext-decoration:\s*underline/, 'expected .lp-run-view__board-link to set an explicit text-decoration');
  assert.ok(!/#[0-9A-Fa-f]{3,8}\b/.test(block), '.lp-run-view__board-link rule must not hard-code a hex color');
});

test('hygiene: run-view.js contains no em dash or en dash', () => {
  assert.ok(!RUN_VIEW_SOURCE.includes(EM_DASH), 'run-view.js contains an em dash (U+2014)');
  assert.ok(!RUN_VIEW_SOURCE.includes(EN_DASH), 'run-view.js contains an en dash (U+2013)');
});

test('safety: run-view.js never assigns a dynamic value to .innerHTML', () => {
  // No .innerHTML assignment of any kind appears in the module: every
  // dynamic value (lane title, model, log title, board URL, error text)
  // is written through textContent/property assignment on elements built
  // with document.createElement instead.
  assert.ok(
    !/\.innerHTML\s*=/.test(RUN_VIEW_SOURCE),
    'run-view.js must never assign to .innerHTML (textContent only)'
  );
});
