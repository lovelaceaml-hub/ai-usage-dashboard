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
  moveLane,
  layoutChart,
  mountTeamChart,
} from '../dashboard/lane-planner/team-chart.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEAM_CHART_JS_PATH = path.resolve(__dirname, '..', 'dashboard', 'lane-planner', 'team-chart.js');
const TEAM_CHART_CSS_PATH = path.resolve(__dirname, '..', 'dashboard', 'lane-planner', 'team-chart.css');

// Unicode escape constants to ensure no literal em/en dashes in test source:
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

// ---------------------------------------------------------------------------
// Minimal Fake DOM for plain Node testing
// ---------------------------------------------------------------------------

function classListFor(el) {
  return {
    add(...names) {
      const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean));
      names.forEach((n) => set.add(n));
      el.setAttribute('class', Array.from(set).join(' '));
    },
    remove(...names) {
      const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean));
      names.forEach((n) => set.delete(n));
      el.setAttribute('class', Array.from(set).join(' '));
    },
    contains(name) {
      return (el.getAttribute('class') || '').split(/\s+/).includes(name);
    },
  };
}

function matchesSelector(el, selector) {
  if (selector.startsWith('#')) return el.id === selector.slice(1);
  if (selector.startsWith('.')) return (el.getAttribute('class') || el.className || '').split(/\s+/).includes(selector.slice(1));
  if (selector.startsWith('[')) {
    const m = selector.match(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/);
    if (m) {
      const attr = m[1];
      const val = m[2];
      const actual = el.getAttribute ? el.getAttribute(attr) : null;
      if (val !== undefined) return actual === val;
      return actual !== null;
    }
  }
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
  constructor(ownerDocument, tagName, namespaceURI = null) {
    this.ownerDocument = ownerDocument;
    this.tagName = String(tagName || 'div').toLowerCase();
    this.namespaceURI = namespaceURI;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this._className = '';
    if (namespaceURI === 'http://www.w3.org/2000/svg') {
      Object.defineProperty(this, 'className', {
        configurable: true,
        enumerable: true,
        get: () => this._className,
        set: () => {
          throw new TypeError('SVGElement.className is read-only in this fake browser');
        },
      });
    } else {
      Object.defineProperty(this, 'className', {
        configurable: true,
        enumerable: true,
        get: () => this._className,
        set: (value) => {
          this._className = String(value);
        },
      });
    }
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
    if (name === 'class') this._className = String(val);
    if (name.startsWith('data-')) {
      const key = name.slice(5);
      this.dataset[key] = String(val);
    }
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }

  removeAttribute(name) {
    delete this.attributes[name];
    if (name.startsWith('data-')) {
      delete this.dataset[name.slice(5)];
    }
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
    evt.target = evt.target || this;
    evt.currentTarget = this;
    for (const fn of this._listeners[type] || []) {
      fn(evt);
    }
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  getBoundingClientRect() {
    return { width: 800, height: 600, top: 0, left: 0 };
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
    this.activeElement = null;
  }

  createElement(tag) {
    return new FakeElement(this, tag);
  }

  createElementNS(_ns, tag) {
    return new FakeElement(this, tag, _ns);
  }

  getElementById(id) {
    return findDescendant(this.head, `#${id}`) || findDescendant(this.body, `#${id}`);
  }
}

function makeContainer() {
  const doc = new FakeDocument();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  return { doc, container };
}

function makeResizeView(withObserver) {
  const timers = new Map();
  let nextTimerId = 0;
  const view = {
    setTimeout(callback, delay) {
      assert.strictEqual(delay, 150);
      const id = ++nextTimerId;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    flushTimers() {
      const callbacks = [...timers.values()];
      timers.clear();
      callbacks.forEach((callback) => callback());
    },
  };

  if (withObserver) {
    view.ResizeObserver = class FakeResizeObserver {
      constructor(callback) {
        this.callback = callback;
        this.target = null;
        this.disconnected = false;
        view.observer = this;
      }

      observe(target) {
        this.target = target;
      }

      disconnect() {
        this.disconnected = true;
      }

      notify() {
        this.callback([{ target: this.target }]);
      }
    };
  } else {
    const listeners = new Set();
    view.addEventListener = (type, listener) => {
      if (type === 'resize') listeners.add(listener);
    };
    view.removeEventListener = (type, listener) => {
      if (type === 'resize') listeners.delete(listener);
    };
    view.dispatchResize = () => {
      [...listeners].forEach((listener) => listener());
    };
    view.resizeListenerCount = () => listeners.size;
  }

  return view;
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    Object.keys(obj).forEach((key) => deepFreeze(obj[key]));
  }
  return obj;
}

// ---------------------------------------------------------------------------
// Pure Function Tests: stateStyle and KNOWN_STATES
// ---------------------------------------------------------------------------

test('stateStyle: returns distinct styles for all known states, neutral for unknown', () => {
  for (const st of KNOWN_STATES) {
    const s = stateStyle(st);
    assert.ok(s.bg, `missing bg for ${st}`);
    assert.ok(s.text, `missing text for ${st}`);
    assert.ok(s.border, `missing border for ${st}`);
  }
  const fallback = stateStyle('completely-unrecognized-state');
  assert.deepStrictEqual(fallback, STATE_STYLES.unknown);

  // Unknown state must never render with green or teal success colors
  assert.notStrictEqual(STATE_STYLES.unknown.border, STATE_STYLES.landed.border);
  assert.notStrictEqual(STATE_STYLES.unknown.bg, STATE_STYLES.landed.bg);
  assert.strictEqual(STATE_STYLES.unknown.text, '#57697F');
});

// ---------------------------------------------------------------------------
// Pure Function Tests: moveLane immutability and contract
// ---------------------------------------------------------------------------

test('moveLane: moves lane between teams without mutating input layout', () => {
  const layout = {
    schemaVersion: 2,
    title: 'Wave 3',
    planId: '2026-09-07-wave3',
    targetDocsDir: '/Users/anthony/Projects/docs',
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0', 'R1'] },
      { id: 'build', name: 'Build', members: ['L1'] },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', customField: 42 },
      { id: 'R1', teamId: 'recon', role: 'researcher' },
      { id: 'L1', teamId: 'build', role: 'writer' },
    ],
  };

  deepFreeze(layout);

  const next = moveLane(layout, 'L0', 'build');

  // Next layout reflects the move
  assert.notStrictEqual(next, layout);
  assert.deepStrictEqual(next.teams[0].members, ['R1']);
  assert.deepStrictEqual(next.teams[1].members, ['L1', 'L0']);
  assert.strictEqual(next.lanes[0].teamId, 'build');
  assert.strictEqual(next.lanes[0].customField, 42, 'preserves extra fields untouched');

  // Input layout was not mutated
  assert.deepStrictEqual(layout.teams[0].members, ['L0', 'R1']);
  assert.deepStrictEqual(layout.teams[1].members, ['L1']);
  assert.strictEqual(layout.lanes[0].teamId, 'recon');
});

test('moveLane: no-op when lane is already in target team or IDs do not exist', () => {
  const layout = {
    schemaVersion: 2,
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'recon' }],
  };
  deepFreeze(layout);

  assert.strictEqual(moveLane(layout, 'L0', 'recon'), layout);
  assert.strictEqual(moveLane(layout, 'nonexistent-lane', 'recon'), layout);
  assert.strictEqual(moveLane(layout, 'L0', 'nonexistent-team'), layout);
});

// ---------------------------------------------------------------------------
// Geometry Tests: layoutChart with 5-lane team beside 1-lane team
// ---------------------------------------------------------------------------

test('layoutChart: renders 5-lane team beside 1-lane team with correct scaling and all 4 edge kinds', () => {
  const layout = {
    schemaVersion: 2,
    title: 'Five beside One',
    planId: '2026-09-07-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
    coordinator: { modelId: 'fable-5-1', effort: 'high' },
    teams: [
      {
        id: 'recon',
        name: 'Recon',
        members: ['L0'],
        review: null,
        handsTo: ['build'],
      },
      {
        id: 'build',
        name: 'Build',
        members: ['L1', 'L2', 'L3', 'L4', 'L5'],
        review: { modelId: 'sonnet-5', effort: 'high' },
        handsTo: [],
      },
      {
        id: 'integration',
        name: 'Integration',
        members: ['L6'],
        review: { modelId: 'opus-5', effort: 'high' },
        dependsOn: ['recon', 'build'],
        loop: { maxRounds: 3, stopOn: 'the landing review returns PASS' },
      },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Parser' },
      { id: 'L2', teamId: 'build', role: 'writer', title: 'Chart' },
      { id: 'L3', teamId: 'build', role: 'writer', title: 'Page' },
      { id: 'L4', teamId: 'build', role: 'writer', title: 'Rules' },
      { id: 'L5', teamId: 'build', role: 'writer', title: 'Catalog' },
      { id: 'L6', teamId: 'integration', role: 'writer', title: 'Deploy' },
    ],
  };

  const geom = layoutChart(layout);

  // 1. Teams geometry scaling
  const recon = geom.teams.find((t) => t.id === 'recon');
  const build = geom.teams.find((t) => t.id === 'build');
  const integration = geom.teams.find((t) => t.id === 'integration');

  assert.ok(recon, 'recon team present');
  assert.ok(build, 'build team present');
  assert.ok(integration, 'integration team present');

  assert.strictEqual(recon.lanes.length, 1);
  assert.strictEqual(build.lanes.length, 5);
  assert.ok(
    build.height > recon.height,
    `5-lane team height (${build.height}) must exceed 1-lane team height (${recon.height})`
  );

  // Side by side placement in desktop mode
  assert.ok(
    build.x > recon.x + recon.width,
    'build team sits to the right of recon team'
  );

  // Integration team sits below the tallest worker team
  assert.ok(
    integration.y > build.y + build.height,
    'integration team sits below the build team'
  );

  // Lane cards are strictly inside their team bounding boxes
  build.lanes.forEach((card) => {
    assert.ok(card.x >= build.x, 'card x >= team x');
    assert.ok(card.x + card.width <= build.x + build.width, 'card right <= team right');
    assert.ok(card.y >= build.y, 'card y >= team y');
    assert.ok(card.y + card.height <= build.y + build.height, 'card bottom <= team bottom');
  });

  recon.lanes.forEach((card) => {
    assert.ok(card.x >= recon.x);
    assert.ok(card.x + card.width <= recon.x + recon.width);
    assert.ok(card.y >= recon.y);
    assert.ok(card.y + card.height <= recon.y + recon.height);
  });

  // 2. All four edge kinds are present
  const edgeKinds = new Set(geom.edges.map((e) => e.kind));
  assert.ok(edgeKinds.has('launch'), 'launch edge present');
  assert.ok(edgeKinds.has('hands-to'), 'hands-to edge present');
  assert.ok(edgeKinds.has('depends-on'), 'depends-on edge present');
  assert.ok(edgeKinds.has('loop'), 'loop edge present');

  // 3. Every label is strictly inside the viewBox
  const { viewBox, labels } = geom;
  assert.ok(labels.length >= 4, 'at least 4 edge labels generated');

  labels.forEach((l) => {
    assert.ok(
      l.bbox.x1 >= viewBox.x,
      `label ${l.id} (${l.text}) left ${l.bbox.x1} < viewBox x ${viewBox.x}`
    );
    assert.ok(
      l.bbox.x2 <= viewBox.x + viewBox.width,
      `label ${l.id} (${l.text}) right ${l.bbox.x2} > viewBox width ${viewBox.width}`
    );
    assert.ok(
      l.bbox.y1 >= viewBox.y,
      `label ${l.id} (${l.text}) top ${l.bbox.y1} < viewBox y ${viewBox.y}`
    );
    assert.ok(
      l.bbox.y2 <= viewBox.y + viewBox.height,
      `label ${l.id} (${l.text}) bottom ${l.bbox.y2} > viewBox height ${viewBox.height}`
    );
  });

  // 4. No overlapping labels
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const a = labels[i];
      const b = labels[j];
      const overlap = !(
        a.bbox.x2 < b.bbox.x1 ||
        a.bbox.x1 > b.bbox.x2 ||
        a.bbox.y2 < b.bbox.y1 ||
        a.bbox.y1 > b.bbox.y2
      );
      assert.strictEqual(
        overlap,
        false,
        `Labels overlap: "${a.text}" and "${b.text}"`
      );
    }
  }
});

test('layoutChart: responsive stacked mode below 700px keeps all labels inside viewBox and non-overlapping', () => {
  const layout = {
    schemaVersion: 2,
    title: 'Mobile Stacked',
    planId: '2026-09-07-mobile',
    coordinator: { modelId: 'fable-5-1', effort: 'high' },
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'], handsTo: ['build'] },
      { id: 'build', name: 'Build', members: ['L1'], dependsOn: ['recon'], loop: { maxRounds: 2, stopOn: 'PASS' } },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Task 1' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Task 2' },
    ],
  };

  const geom = layoutChart(layout, { width: 375, stacked: true });

  assert.strictEqual(geom.viewBox.width, 375);
  assert.ok(geom.teams.length === 2);

  // Teams stack vertically: x positions match, y increases
  assert.strictEqual(geom.teams[0].x, geom.teams[1].x);
  assert.ok(geom.teams[1].y > geom.teams[0].y + geom.teams[0].height);

  // Check all labels inside viewBox
  geom.labels.forEach((l) => {
    assert.ok(l.bbox.x1 >= 0, `left ${l.bbox.x1} < 0`);
    assert.ok(l.bbox.x2 <= 375, `right ${l.bbox.x2} > 375 for "${l.text}"`);
    assert.ok(l.bbox.y1 >= 0);
    assert.ok(l.bbox.y2 <= geom.viewBox.height);
  });

  // Check no overlapping labels
  for (let i = 0; i < geom.labels.length; i++) {
    for (let j = i + 1; j < geom.labels.length; j++) {
      const a = geom.labels[i];
      const b = geom.labels[j];
      const overlap = !(
        a.bbox.x2 < b.bbox.x1 ||
        a.bbox.x1 > b.bbox.x2 ||
        a.bbox.y2 < b.bbox.y1 ||
        a.bbox.y1 > b.bbox.y2
      );
      assert.strictEqual(overlap, false, `Labels overlap: "${a.text}" and "${b.text}"`);
    }
  }
});

test('layoutChart and mountTeamChart keep every narrow stacked rect width positive', () => {
  const layout = {
    title: 'Narrow Chart',
    teams: [{ id: 'build', name: 'Build', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'build', role: 'writer', title: 'Task' }],
  };
  for (const width of [34, 20]) {
    const geom = layoutChart(layout, { width, stacked: true });
    [...geom.teams, ...geom.lanes, geom.orchestrator].forEach((item) => {
      assert.ok(item.width > 0, `expected positive geometry width at ${width}px`);
    });
  }

  const { container } = makeContainer();
  container.getBoundingClientRect = () => ({ width: 34, height: 600, top: 0, left: 0 });
  const chart = mountTeamChart(container, { getLayout: () => layout });
  container.querySelectorAll('rect').forEach((rect) => {
    assert.ok(Number(rect.getAttribute('width')) > 0, 'expected every rendered rect width to be positive');
  });
  chart.destroy();
});

test('layoutChart: long team names and lane titles are labeled, contained, and truncated', () => {
  const longTeamName = 'T'.repeat(60);
  const longLaneTitle = 'L'.repeat(80);
  const layout = {
    teams: [
      { id: 'long-team', name: longTeamName, members: ['long-lane'] },
      { id: 'beside', name: 'Beside', members: [] },
    ],
    lanes: [
      { id: 'long-lane', teamId: 'long-team', title: longLaneTitle, role: 'writer' },
    ],
  };

  const geom = layoutChart(layout, { width: 920 });
  const teamLabel = geom.labels.find((label) => label.id === 'team-long-team');
  const laneLabel = geom.labels.find((label) => label.id === 'lane-long-lane');

  assert.ok(teamLabel, 'team name label is present');
  assert.ok(laneLabel, 'lane title label is present');
  assert.ok(teamLabel.text.includes('\u2026'), 'team name is truncated with an ellipsis');
  assert.ok(laneLabel.text.includes('\u2026'), 'lane title is truncated with an ellipsis');

  geom.labels.forEach((label) => {
    assert.ok(label.bbox.x1 >= geom.viewBox.x);
    assert.ok(label.bbox.x2 <= geom.viewBox.x + geom.viewBox.width);
    assert.ok(label.bbox.y1 >= geom.viewBox.y);
    assert.ok(label.bbox.y2 <= geom.viewBox.y + geom.viewBox.height);
  });

  for (let i = 0; i < geom.labels.length; i++) {
    for (let j = i + 1; j < geom.labels.length; j++) {
      const a = geom.labels[i];
      const b = geom.labels[j];
      const overlap = !(
        a.bbox.x2 < b.bbox.x1 ||
        a.bbox.x1 > b.bbox.x2 ||
        a.bbox.y2 < b.bbox.y1 ||
        a.bbox.y1 > b.bbox.y2
      );
      assert.strictEqual(overlap, false, `Labels overlap: "${a.text}" and "${b.text}"`);
    }
  }
});

// ---------------------------------------------------------------------------
// Component Tests: mountTeamChart in Planned Mode
// ---------------------------------------------------------------------------

test('mountTeamChart: SVG namespace elements render in planned and live mode with browser-safe classes', async () => {
  const { container } = makeContainer();
  const layout = {
    title: 'Namespace Test',
    runTreePath: '/tmp/run-tree',
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'recon', title: 'Attack', role: 'critic' }],
  };

  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    fetchJson: async () => ({ lanes: [] }),
  });

  assert.ok(container.querySelector('svg'), 'planned SVG rendered');
  assert.strictEqual(container.querySelector('svg').getAttribute('role'), 'group');
  assert.ok(container.querySelector('svg').getAttribute('aria-labelledby'));
  await chart.setMode('live');
  assert.ok(container.querySelector('svg'), 'live SVG rendered');
  assert.strictEqual(
    container.querySelector('svg').getAttribute('class'),
    'lp-team-chart__svg'
  );
  const liveCard = container.querySelector('[data-lane-id="L0"]');
  assert.strictEqual(liveCard.getAttribute('role'), null);
  assert.ok(liveCard.getAttribute('aria-label'));
  assert.strictEqual(liveCard.getAttribute('aria-disabled'), 'true');
  chart.destroy();
});

test('mountTeamChart: restores focus after a moved lane is re-rendered and announces the move', () => {
  const { doc, container } = makeContainer();
  let currentLayout = {
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: [] },
    ],
    lanes: [{ id: 'L0', teamId: 'recon', title: 'Attack plan', role: 'critic' }],
  };

  const chart = mountTeamChart(container, {
    getLayout: () => currentLayout,
    onLayoutChange: (nextLayout) => {
      currentLayout = nextLayout;
    },
  });

  const card = container.querySelector('[data-lane-id="L0"]');
  card.trigger('keydown', { key: 'Enter', preventDefault: () => {} });
  const moveButton = container.querySelector('.lp-team-chart__menu-item');
  moveButton.trigger('click', { stopPropagation: () => {} });

  const liveRegion = container.querySelector('[aria-live="polite"]');
  assert.strictEqual(liveRegion.getAttribute('role'), 'status');
  assert.strictEqual(liveRegion.textContent, 'Moved Attack plan to Build');

  chart.update(currentLayout);
  assert.strictEqual(doc.activeElement, container.querySelector('[data-lane-id="L0"]'));
  assert.strictEqual(
    container.querySelector('[data-lane-id="L0"]').getAttribute('data-team-id'),
    'build'
  );
  chart.destroy();
});

test('mountTeamChart: update restores focus to the lane whose open menu was closed', () => {
  const { doc, container } = makeContainer();
  const layout = {
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: [] },
    ],
    lanes: [{ id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' }],
  };

  const chart = mountTeamChart(container, { getLayout: () => layout });
  const card = container.querySelector('[data-lane-id="L0"]');
  card.trigger('click');
  assert.ok(container.querySelector('.lp-team-chart__menu'), 'menu appeared');

  chart.update(layout);

  assert.strictEqual(container.querySelector('.lp-team-chart__menu'), null);
  assert.strictEqual(doc.activeElement, container.querySelector('[data-lane-id="L0"]'));
  chart.destroy();
});

test('mountTeamChart: renders orchestrator, teams, lane cards, and legend', () => {
  const { container } = makeContainer();
  const layout = {
    schemaVersion: 2,
    title: 'Test Plan',
    coordinator: { modelId: 'fable-5-1', effort: 'high' },
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: ['L1'] },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack plan' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Write parser' },
    ],
  };

  const chart = mountTeamChart(container, {
    getLayout: () => layout,
  });

  assert.ok(container.textContent.includes('Recon'));
  assert.ok(container.textContent.includes('Build'));
  assert.ok(container.textContent.includes('Attack plan'));
  assert.ok(container.textContent.includes('Write parser'));
  assert.ok(container.textContent.includes('Fable 5.1'));

  // Legend rendered
  assert.ok(container.textContent.includes('Launches.'));
  assert.ok(container.textContent.includes('Hands over.'));
  assert.ok(container.textContent.includes('Depends on.'));
  assert.ok(container.textContent.includes('Loops back.'));

  chart.destroy();
  assert.strictEqual(container.children.length, 0);
});

test('mountTeamChart: scopes every SVG id and reference per chart instance', () => {
  const doc = new FakeDocument();
  const firstContainer = doc.createElement('div');
  const secondContainer = doc.createElement('div');
  doc.body.appendChild(firstContainer);
  doc.body.appendChild(secondContainer);
  const layout = {
    title: 'Scoped IDs',
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'], handsTo: ['build'] },
      { id: 'build', name: 'Build', members: ['L1'], dependsOn: ['recon'], loop: { maxRounds: 2 } },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', title: 'Recon lane' },
      { id: 'L1', teamId: 'build', title: 'Build lane' },
    ],
  };

  const firstChart = mountTeamChart(firstContainer, { getLayout: () => layout });
  const secondChart = mountTeamChart(secondContainer, { getLayout: () => layout });
  const allIds = findAllDescendants(doc.body, '[id]').map((element) => element.id);

  assert.strictEqual(new Set(allIds).size, allIds.length);
  [firstContainer, secondContainer].forEach((container) => {
    const svg = container.querySelector('svg');
    const labelledBy = svg.getAttribute('aria-labelledby').split(/\s+/);
    assert.strictEqual(labelledBy.length, 2);
    labelledBy.forEach((id) => assert.ok(svg.querySelector(`#${id}`)));
    svg.querySelectorAll('[marker-end]').forEach((element) => {
      const match = element.getAttribute('marker-end').match(/^url\(#([^)]*)\)$/);
      assert.ok(match);
      assert.ok(svg.querySelector(`#${match[1]}`));
    });
  });

  firstChart.destroy();
  secondChart.destroy();
});

test('mountTeamChart: keyboard menu moves a lane and calls onLayoutChange', () => {
  const { container } = makeContainer();
  let currentLayout = {
    schemaVersion: 2,
    title: 'Interactive Test',
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: ['L1'] },
      { id: 'tooling', name: 'Tooling', members: [] },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Parser' },
    ],
  };

  const emittedLayouts = [];
  const chart = mountTeamChart(container, {
    getLayout: () => currentLayout,
    onLayoutChange: (next) => {
      emittedLayouts.push(next);
      currentLayout = next;
    },
  });

  // 1. Keyboard move
  const cardL0 = container.querySelector('[data-lane-id="L0"]');
  assert.ok(cardL0, 'lane card L0 exists');
  assert.strictEqual(cardL0.getAttribute('tabindex'), '0');
  assert.strictEqual(cardL0.getAttribute('role'), 'button');
  assert.strictEqual(container.querySelectorAll('[draggable]').length, 0);

  // Pressing Enter on L0 opens move menu
  cardL0.trigger('keydown', { key: 'Enter', preventDefault: () => {} });

  const menu = container.querySelector('.lp-team-chart__menu');
  assert.ok(menu, 'menu appeared');

  // Menu items list other teams (Build, Tooling), but not Recon
  const menuItems = menu.querySelectorAll('.lp-team-chart__menu-item');
  assert.strictEqual(menuItems.length, 2);
  assert.strictEqual(menuItems[0].textContent, 'Move to Build');
  assert.strictEqual(menuItems[1].textContent, 'Move to Tooling');

  // Select Move to Build
  menuItems[0].trigger('click', { stopPropagation: () => {} });

  assert.strictEqual(emittedLayouts.length, 1);
  const keyboardResult = emittedLayouts[0];
  assert.deepStrictEqual(keyboardResult.teams[0].members, []);
  assert.deepStrictEqual(keyboardResult.teams[1].members, ['L1', 'L0']);
  assert.strictEqual(keyboardResult.lanes[0].teamId, 'build');

  chart.destroy();
});

test('mountTeamChart: ResizeObserver re-renders with the measured width and stops after destroy', () => {
  const { doc, container } = makeContainer();
  let measuredWidth = 375;
  let measurementCount = 0;
  container.getBoundingClientRect = () => {
    measurementCount += 1;
    return { width: measuredWidth, height: 600, top: 0, left: 0 };
  };
  const view = makeResizeView(true);
  doc.defaultView = view;
  const layout = {
    title: 'Resize Test',
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: ['L1'] },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Parser' },
    ],
  };

  const chart = mountTeamChart(container, { getLayout: () => layout });
  assert.strictEqual(container.querySelector('svg').getAttribute('viewBox').split(' ')[2], '375');
  assert.ok(container.classList.contains('lp-team-chart--stacked'));

  measuredWidth = 920;
  view.observer.notify();
  assert.strictEqual(measurementCount, 1);
  view.flushTimers();

  const svg = container.querySelector('svg');
  assert.strictEqual(svg.getAttribute('viewBox').split(' ')[2], '920');
  assert.ok(!container.classList.contains('lp-team-chart--stacked'));
  const teamGroups = container.querySelectorAll('.lp-team-group');
  assert.notStrictEqual(teamGroups[0].querySelector('rect').getAttribute('x'), teamGroups[1].querySelector('rect').getAttribute('x'));

  chart.destroy();
  const measurementsAfterDestroy = measurementCount;
  assert.ok(view.observer.disconnected);
  view.observer.notify();
  view.flushTimers();
  assert.strictEqual(measurementCount, measurementsAfterDestroy);
});

test('mountTeamChart: ResizeObserver closes an open move menu before re-rendering', () => {
  const { container } = makeContainer();
  let measuredWidth = 375;
  container.getBoundingClientRect = () => ({
    width: measuredWidth,
    height: 600,
    top: 0,
    left: 0,
  });
  const view = makeResizeView(true);
  container.ownerDocument.defaultView = view;
  const layout = {
    title: 'Resize Menu Test',
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: ['L1'] },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Parser' },
    ],
  };

  const chart = mountTeamChart(container, { getLayout: () => layout });
  const card = container.querySelector('[data-lane-id="L0"]');
  card.trigger('click');
  assert.ok(container.querySelector('.lp-team-chart__menu'), 'menu appeared');

  measuredWidth = 920;
  view.observer.notify();
  view.flushTimers();

  assert.strictEqual(container.querySelector('.lp-team-chart__menu'), null);
  assert.strictEqual(container.querySelector('svg').getAttribute('viewBox').split(' ')[2], '920');
  chart.destroy();
});

test('mountTeamChart: resize event fallback re-renders with the measured width and is removed on destroy', () => {
  const { doc, container } = makeContainer();
  let measuredWidth = 375;
  let measurementCount = 0;
  container.getBoundingClientRect = () => {
    measurementCount += 1;
    return { width: measuredWidth, height: 600, top: 0, left: 0 };
  };
  const view = makeResizeView(false);
  doc.defaultView = view;
  const layout = {
    title: 'Resize Event Test',
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: ['L1'] },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Parser' },
    ],
  };

  const chart = mountTeamChart(container, { getLayout: () => layout });
  assert.strictEqual(view.resizeListenerCount(), 1);
  measuredWidth = 920;
  view.dispatchResize();
  assert.strictEqual(measurementCount, 1);
  view.flushTimers();

  const svg = container.querySelector('svg');
  assert.strictEqual(svg.getAttribute('viewBox').split(' ')[2], '920');
  assert.ok(!container.classList.contains('lp-team-chart--stacked'));
  const teamGroups = container.querySelectorAll('.lp-team-group');
  assert.notStrictEqual(teamGroups[0].querySelector('rect').getAttribute('x'), teamGroups[1].querySelector('rect').getAttribute('x'));

  chart.destroy();
  const measurementsAfterDestroy = measurementCount;
  assert.strictEqual(view.resizeListenerCount(), 0);
  view.dispatchResize();
  view.flushTimers();
  assert.strictEqual(measurementCount, measurementsAfterDestroy);
});

test('mountTeamChart: lane id text uses the accessible ink fill', () => {
  const { container } = makeContainer();
  const chart = mountTeamChart(container, {
    getLayout: () => ({
      teams: [{ id: 'build', name: 'Build', members: ['L0'] }],
      lanes: [{ id: 'L0', teamId: 'build', role: 'writer', title: 'Build lane' }],
    }),
  });
  const card = container.querySelector('[data-lane-id="L0"]');
  const laneIdText = card.querySelector('.n-lane-id');
  assert.equal(laneIdText.getAttribute('fill'), 'var(--ink)');
  chart.destroy();
});

test('mountTeamChart: card meta text carries the accessible ink fill class', () => {
  const { container } = makeContainer();
  const chart = mountTeamChart(container, {
    getLayout: () => ({
      teams: [{ id: 'build', name: 'Build', members: ['L0'] }],
      lanes: [{ id: 'L0', teamId: 'build', role: 'writer', title: 'Build lane' }],
    }),
  });
  const meta = container.querySelector('[data-lane-id="L0"]').querySelector('.n-card-meta');
  assert.ok(meta, 'the rendered lane card must have a meta text element');
  assert.strictEqual(meta.getAttribute('class'), 'n-card-meta');
  const css = fs.readFileSync(TEAM_CHART_CSS_PATH, 'utf8');
  const ruleStart = css.indexOf('.n-card-meta {');
  const ruleEnd = css.indexOf('}', ruleStart);
  assert.ok(ruleStart !== -1 && ruleEnd !== -1, 'the meta class rule must exist');
  assert.match(css.slice(ruleStart, ruleEnd), /fill:\s*var\(--ink\)/);
  chart.destroy();
});

test('mountTeamChart: move menu updates aria-expanded on the lane card', () => {
  const { container } = makeContainer();
  const chart = mountTeamChart(container, {
    getLayout: () => ({
      teams: [
        { id: 'recon', name: 'Recon', members: ['L0'] },
        { id: 'build', name: 'Build', members: [] },
      ],
      lanes: [{ id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' }],
    }),
  });
  const card = container.querySelector('[data-lane-id="L0"]');
  assert.equal(card.getAttribute('aria-haspopup'), 'menu');
  assert.equal(card.getAttribute('aria-expanded'), 'false');

  card.trigger('click');
  assert.equal(card.getAttribute('aria-expanded'), 'true');
  const cancel = container.querySelector('.lp-team-chart__menu-cancel');
  cancel.trigger('click', { stopPropagation: () => {} });
  assert.equal(card.getAttribute('aria-expanded'), 'false');
  chart.destroy();
});

test('mountTeamChart: one team announces that a lane has nowhere else to move', () => {
  const { container } = makeContainer();
  const chart = mountTeamChart(container, {
    getLayout: () => ({
      teams: [{ id: 'build', name: 'Build', members: ['L0'] }],
      lanes: [{ id: 'L0', teamId: 'build', role: 'writer', title: 'Build lane' }],
    }),
  });
  const card = container.querySelector('[data-lane-id="L0"]');

  card.trigger('keydown', { key: 'Enter', preventDefault: () => {} });

  assert.strictEqual(container.querySelector('.lp-team-chart__menu'), null);
  assert.strictEqual(card.getAttribute('aria-expanded'), 'false');
  assert.ok(container.querySelector('[aria-live="polite"]').textContent.trim());
  chart.destroy();
});

// ---------------------------------------------------------------------------
// Component Tests: mountTeamChart in Live Mode
// ---------------------------------------------------------------------------

test('mountTeamChart: getRunTreePath takes precedence over other live path options', async () => {
  const { container } = makeContainer();
  const layout = {
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'recon', title: 'Attack', role: 'critic' }],
    runTreePath: '/layout/path',
  };
  let requestedUrl = '';
  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    getRunTreePath: () => '/live/path',
    runTreePath: '/dependency/path',
    fetchJson: async (url) => {
      requestedUrl = url;
      return { lanes: [] };
    },
  });

  await chart.setMode('live');
  assert.ok(requestedUrl.includes(encodeURIComponent('/live/path')));
  assert.ok(!requestedUrl.includes(encodeURIComponent('/dependency/path')));
  chart.destroy();
});

test('mountTeamChart: live mode disables move controls, never calls onLayoutChange, and colors cards by state', async () => {
  const { container } = makeContainer();
  const layout = {
    schemaVersion: 2,
    title: 'Live Run Test',
    planId: '2026-09-07-live',
    targetDocsDir: '/Users/anthony/Projects/docs',
    runTreePath: '/Users/anthony/Projects/docs/runs/2026-09-07-live',
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'] },
      { id: 'build', name: 'Build', members: ['L1', 'L2'] },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' },
      { id: 'L1', teamId: 'build', role: 'writer', title: 'Parser' },
      { id: 'L2', teamId: 'build', role: 'writer', title: 'Unknown task' },
    ],
  };

  let layoutChangeCalled = false;
  const fakeFetchJson = async (url) => {
    assert.ok(url.includes('/api/lane-planner/run'));
    return {
      lanes: [
        { id: 'L0', state: 'landed' },
        { id: 'L1', state: 'running' },
        // L2 omitted to test missing lane fallback to unknown
      ],
    };
  };

  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    onLayoutChange: () => { layoutChangeCalled = true; },
    fetchJson: fakeFetchJson,
  });

  await chart.setMode('live');
  assert.strictEqual(chart.getMode(), 'live');

  // Verify card state mappings
  const cardL0 = container.querySelector('[data-lane-id="L0"]');
  const cardL1 = container.querySelector('[data-lane-id="L1"]');
  const cardL2 = container.querySelector('[data-lane-id="L2"]');

  assert.strictEqual(cardL0.getAttribute('data-state'), 'landed');
  assert.strictEqual(cardL1.getAttribute('data-state'), 'running');
  assert.strictEqual(cardL2.getAttribute('data-state'), 'unknown', 'missing lane defaults to unknown');

  // Verify move controls are disabled in live mode
  assert.strictEqual(cardL0.getAttribute('tabindex'), '-1');
  assert.strictEqual(cardL0.getAttribute('aria-disabled'), 'true');

  // Enter key does not open menu
  cardL0.trigger('keydown', { key: 'Enter' });
  const menu = container.querySelector('.lp-team-chart__menu');
  assert.strictEqual(menu, null, 'menu must not open in live mode');

  // Drag drop does not change layout
  const buildGroup = container.querySelector('[data-team-id="build"]');
  buildGroup.trigger('drop', {
    dataTransfer: { getData: () => 'L0' },
    preventDefault: () => {},
  });
  assert.strictEqual(layoutChangeCalled, false, 'live mode must never call onLayoutChange');

  // Switch back to planned mode: restores controls
  await chart.setMode('planned');
  assert.strictEqual(chart.getMode(), 'planned');
  const restoredCardL0 = container.querySelector('[data-lane-id="L0"]');
  assert.strictEqual(restoredCardL0.getAttribute('tabindex'), '0');
  assert.strictEqual(restoredCardL0.getAttribute('role'), 'button');
  assert.strictEqual(restoredCardL0.getAttribute('aria-haspopup'), 'menu');

  chart.destroy();
});

test('mountTeamChart: live mode on fetch failure marks all cards as unknown', async () => {
  const { container } = makeContainer();
  const layout = {
    schemaVersion: 2,
    title: 'Failing Live Run',
    planId: '2026-09-07-fail',
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'recon', role: 'critic', title: 'Attack' }],
  };

  const failingFetch = async () => {
    throw new Error('run tree not found');
  };

  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    fetchJson: failingFetch,
  });

  await chart.setMode('live');
  const cardL0 = container.querySelector('[data-lane-id="L0"]');
  assert.strictEqual(cardL0.getAttribute('data-state'), 'unknown');

  chart.destroy();
});

test('mountTeamChart: edge paths and legend use distinct non-color patterns and titles', () => {
  const { container } = makeContainer();
  const layout = {
    teams: [
      { id: 'recon', name: 'Recon', members: ['L0'], handsTo: ['build'] },
      { id: 'build', name: 'Build', members: ['L1'], dependsOn: ['recon'], loop: { maxRounds: 2 } },
    ],
    lanes: [
      { id: 'L0', teamId: 'recon', title: 'Recon lane' },
      { id: 'L1', teamId: 'build', title: 'Build lane' },
    ],
  };

  const chart = mountTeamChart(container, { getLayout: () => layout });
  const edgePaths = container.querySelectorAll('.lp-team-chart__edge');
  const expected = {
    launch: null,
    'hands-to': '6 4',
    'depends-on': '2 4',
    loop: '8 3',
  };

  Object.entries(expected).forEach(([kind, dash]) => {
    const path = edgePaths.find((candidate) => candidate.getAttribute('data-edge-kind') === kind);
    assert.ok(path, `${kind} edge is rendered`);
    assert.strictEqual(path.getAttribute('stroke-dasharray'), dash);
    const title = path.querySelector('title');
    assert.ok(title, `${kind} edge has an SVG title`);
    assert.ok(title.textContent.startsWith(`${kind}: `));
    assert.ok(title.textContent.includes(' to '));
  });

  const swatches = container.querySelectorAll('.lp-team-chart__legend-swatch');
  assert.strictEqual(swatches.length, 4);
  const legendDashes = swatches.map((swatch) => {
    const line = swatch.querySelector('line');
    return line.getAttribute('stroke-dasharray');
  });
  assert.deepStrictEqual(legendDashes, [null, '6 4', '2 4', '8 3']);
  const loopLine = swatches[3].querySelector('line');
  assert.ok(loopLine.getAttribute('marker-end'));
  assert.ok(container.querySelector('[data-edge-kind="loop"]').getAttribute('marker-end'));
  assert.ok(container.querySelector('[data-edge-kind="loop"]').getAttribute('d').includes(' C '));
  chart.destroy();
});

test('layoutChart: launch edges target every root team and skip dependent teams', () => {
  const layout = {
    teams: [
      { id: 'root', name: 'Root', members: [] },
      { id: 'dependent', name: 'Dependent', members: [], dependsOn: ['root'] },
    ],
    lanes: [],
  };

  const geom = layoutChart(layout);
  const launches = geom.edges.filter((edge) => edge.kind === 'launch');
  assert.deepStrictEqual(launches.map((edge) => edge.id), ['launch-root']);
  assert.strictEqual(launches[0].title, 'launch: Orchestrator to Root');
  assert.ok(!geom.edges.some((edge) => edge.id === 'launch-dependent'));
});

test('mountTeamChart: stale live responses cannot overwrite the latest request', async () => {
  const { container } = makeContainer();
  const layout = {
    runTreePath: '/tmp/live-requests',
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'recon', title: 'Attack' }],
  };
  const pending = [];
  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    fetchJson: () => new Promise((resolve) => pending.push(resolve)),
  });

  const earlier = chart.setMode('live');
  const later = chart.setMode('live');
  assert.strictEqual(pending.length, 2);

  pending[1]({ lanes: [{ id: 'L0', state: 'landed' }] });
  await later;
  assert.strictEqual(container.querySelector('[data-lane-id="L0"]').getAttribute('data-state'), 'landed');

  pending[0]({ lanes: [{ id: 'L0', state: 'running' }] });
  await earlier;
  assert.strictEqual(container.querySelector('[data-lane-id="L0"]').getAttribute('data-state'), 'landed');
  chart.destroy();
});

test('mountTeamChart: stale rejection after a newer live response is ignored', async () => {
  const { container } = makeContainer();
  const layout = {
    runTreePath: '/tmp/live-rejection-race',
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'recon', title: 'Attack' }],
  };
  const pending = [];
  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    fetchJson: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  });

  const earlier = chart.setMode('live');
  const later = chart.setMode('live');
  assert.strictEqual(pending.length, 2);

  pending[1].resolve({ lanes: [{ id: 'L0', state: 'landed' }] });
  await later;
  assert.strictEqual(container.querySelector('[data-lane-id="L0"]').getAttribute('data-state'), 'landed');

  pending[0].reject(new Error('stale request failed'));
  await assert.doesNotReject(earlier);
  assert.strictEqual(container.querySelector('[data-lane-id="L0"]').getAttribute('data-state'), 'landed');
  chart.destroy();
});

test('mountTeamChart: a second live mode after planned mode fetches and renders fresh state', async () => {
  const { container } = makeContainer();
  const layout = {
    runTreePath: '/tmp/live-mode-cycle',
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'] }],
    lanes: [{ id: 'L0', teamId: 'recon', title: 'Attack' }],
  };
  let fetchCount = 0;
  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    fetchJson: async () => {
      fetchCount += 1;
      return { lanes: [{ id: 'L0', state: fetchCount === 1 ? 'running' : 'deployed' }] };
    },
  });

  await chart.setMode('live');
  assert.strictEqual(fetchCount, 1);
  assert.strictEqual(container.querySelector('[data-lane-id="L0"]').getAttribute('data-state'), 'running');
  await chart.setMode('planned');
  await chart.setMode('live');
  assert.strictEqual(fetchCount, 2);
  assert.strictEqual(container.querySelector('[data-lane-id="L0"]').getAttribute('data-state'), 'deployed');
  chart.destroy();
});

test('mountTeamChart: switching from live to planned removes every card data-state attribute', async () => {
  const { container } = makeContainer();
  const layout = {
    runTreePath: '/tmp/live-to-planned',
    teams: [{ id: 'recon', name: 'Recon', members: ['L0', 'L1'] }],
    lanes: [
      { id: 'L0', teamId: 'recon', title: 'Attack' },
      { id: 'L1', teamId: 'recon', title: 'Review' },
    ],
  };
  const chart = mountTeamChart(container, {
    getLayout: () => layout,
    fetchJson: async () => ({
      lanes: [
        { id: 'L0', state: 'landed' },
        { id: 'L1', state: 'blocked' },
      ],
    }),
  });

  await chart.setMode('live');
  assert.ok(container.querySelector('[data-lane-id="L0"]').getAttribute('data-state'));
  await chart.setMode('planned');
  container.querySelectorAll('.lp-lane-card').forEach((card) => {
    assert.strictEqual(card.getAttribute('data-state'), null);
  });
  chart.destroy();
});

// ---------------------------------------------------------------------------
// Hygiene and Safety Tests
// ---------------------------------------------------------------------------

test('hygiene: no em dash or en dash in team-chart.js, team-chart.css, or test file', () => {
  const chartJs = fs.readFileSync(TEAM_CHART_JS_PATH, 'utf8');
  const chartCss = fs.readFileSync(TEAM_CHART_CSS_PATH, 'utf8');
  const testFile = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');

  assert.ok(!chartJs.includes(EM_DASH), 'team-chart.js contains an em dash (U+2014)');
  assert.ok(!chartJs.includes(EN_DASH), 'team-chart.js contains an en dash (U+2013)');

  assert.ok(!chartCss.includes(EM_DASH), 'team-chart.css contains an em dash (U+2014)');
  assert.ok(!chartCss.includes(EN_DASH), 'team-chart.css contains an en dash (U+2013)');

  assert.ok(!testFile.includes(EM_DASH), 'test file contains an em dash (U+2014)');
  assert.ok(!testFile.includes(EN_DASH), 'test file contains an en dash (U+2013)');
});

test('safety: team-chart.css contains no hard-coded hex colors', () => {
  const chartCss = fs.readFileSync(TEAM_CHART_CSS_PATH, 'utf8');
  const hexColors = chartCss.match(/#[0-9A-Fa-f]{3,8}\b/g);
  assert.strictEqual(hexColors, null, `team-chart.css must not contain hex colors: ${hexColors}`);
});

test('safety: team-chart.js never assigns dynamic data to innerHTML', () => {
  const chartJs = fs.readFileSync(TEAM_CHART_JS_PATH, 'utf8');
  assert.ok(
    !/\.innerHTML\s*=/.test(chartJs),
    'team-chart.js must never assign to innerHTML'
  );
});
