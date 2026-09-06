// @ts-check
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KNOWN_STATES,
  STATE_STYLES,
  escapeHtml,
  stateStyle,
  formatRunTreePath,
  renderLaneCardHtml,
  renderLaneStripHtml,
  renderLogsHtml,
  renderBoardLinkHtml,
  renderRunViewHtml,
  mountRunView,
} from '../dashboard/lane-planner/run-view.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUN_VIEW_JS_PATH = path.resolve(__dirname, '..', 'dashboard', 'lane-planner', 'run-view.js');

// Unicode escapes to ensure no literal glyphs in test file:
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

// ---------------------------------------------------------------------------
// Plain Node formatting helpers (DOM free)
// ---------------------------------------------------------------------------

test('formatting helpers: escapeHtml escapes dangerous characters', () => {
  assert.strictEqual(escapeHtml('<script>"hello" & \'world\'</script>'), '&lt;script&gt;&quot;hello&quot; &amp; &#39;world&#39;&lt;/script&gt;');
  assert.strictEqual(escapeHtml(null), '');
  assert.strictEqual(escapeHtml(undefined), '');
  assert.strictEqual(escapeHtml(123), '123');
});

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

test('formatting helpers: renderLaneCardHtml renders id, title, state, model, review, and updated', () => {
  const lane = {
    id: 'L1',
    title: 'Writer lane',
    state: 'running',
    model: 'gemini-3.8-flash',
    review: 'pending',
    updated: '2026-09-06T05:00:00Z',
  };
  const html = renderLaneCardHtml(lane);
  assert.ok(html.includes('data-lane-id="L1"'), 'includes data-lane-id');
  assert.ok(html.includes('Writer lane'), 'includes title');
  assert.ok(html.includes('running'), 'includes state');
  assert.ok(html.includes('gemini-3.8-flash'), 'includes model');
  assert.ok(html.includes('pending'), 'includes review');
  assert.ok(html.includes('2026-09-06T05:00:00Z'), 'includes updated');
  assert.ok(html.includes('tabindex="0"'), 'is keyboard focusable');
});

test('formatting helpers: renderLaneCardHtml includes warning when present', () => {
  const lane = {
    id: 'L2',
    title: '',
    state: 'unknown',
    warning: 'malformed front matter',
  };
  const html = renderLaneCardHtml(lane);
  assert.ok(html.includes('malformed front matter'), 'warning rendered');
});

test('formatting helpers: renderLaneStripHtml handles empty and populated lists', () => {
  const empty = renderLaneStripHtml([]);
  assert.ok(empty.includes('No lanes found'), 'empty message shown');

  const populated = renderLaneStripHtml([
    { id: 'L1', state: 'running' },
    { id: 'L2', state: 'landed' },
  ]);
  assert.ok(populated.includes('role="list"'), 'has list role');
  assert.ok(populated.includes('data-lane-id="L1"'), 'includes L1 card');
  assert.ok(populated.includes('data-lane-id="L2"'), 'includes L2 card');
});

test('formatting helpers: renderLogsHtml renders the last 10 log titles, newest first', () => {
  const empty = renderLogsHtml([]);
  assert.ok(empty.includes('No log entries found'), 'empty logs message shown');

  // Create 15 logs
  const logs = [];
  for (let i = 1; i <= 15; i++) {
    logs.push({
      file: `2026-09-06T05-${String(i).padStart(2, '0')}Z-L1-step-${i}.md`,
      stamp: `2026-09-06T05-${String(i).padStart(2, '0')}Z`,
      laneId: 'L1',
      title: `step-${i}`,
    });
  }

  const html = renderLogsHtml(logs);
  assert.ok(html.includes('step-15'), 'includes newest log step-15');
  assert.ok(html.includes('step-6'), 'includes 10th most recent log step-6');
  assert.ok(!html.includes('step-5'), 'excludes 11th oldest log step-5');
  assert.ok(!html.includes('step-1<'), 'excludes oldest log step-1');

  // Confirm step-15 appears before step-6 in the HTML (newest first)
  const idx15 = html.indexOf('step-15');
  const idx6 = html.indexOf('step-6');
  assert.ok(idx15 < idx6, 'step-15 appears before step-6 (newest first)');
});

test('formatting helpers: renderBoardLinkHtml renders link when board URL is present, or not published message', () => {
  const none = renderBoardLinkHtml(null);
  assert.ok(none.includes('Not published'), 'not published message rendered');

  const withBoard = renderBoardLinkHtml('https://claude.ai/code/artifact/test-board-123');
  assert.ok(withBoard.includes('https://claude.ai/code/artifact/test-board-123'), 'board URL rendered');
  assert.ok(withBoard.includes('href="https://claude.ai/code/artifact/test-board-123"'), 'link href attribute rendered');
  assert.ok(withBoard.includes('target="_blank"'), 'target _blank attribute rendered');
});

test('formatting helpers: renderRunViewHtml produces complete markup with error when provided', () => {
  const data = {
    runTreePath: '/Users/anthony/Projects/docs/runs/plan-1',
    board: 'https://claude.ai/code/artifact/test-board',
    lanes: [{ id: 'L1', state: 'running' }],
    logs: [{ file: '2026-09-06-log.md', title: 'log-1' }],
  };
  const normalHtml = renderRunViewHtml(data);
  assert.ok(normalHtml.includes('Run status'), 'heading rendered');
  assert.ok(normalHtml.includes('role="search"'), 'picker search role rendered');
  assert.ok(normalHtml.includes('data-lane-id="L1"'), 'lane card rendered');
  assert.ok(normalHtml.includes('log-1'), 'log rendered');

  const errorHtml = renderRunViewHtml(null, { error: 'Network failure' });
  assert.ok(errorHtml.includes('role="alert"'), 'alert role rendered for error');
  assert.ok(errorHtml.includes('Network failure'), 'error message rendered');
});

// ---------------------------------------------------------------------------
// mountRunView behavior on minimal DOM shim
// ---------------------------------------------------------------------------

class MinimalShimElement {
  constructor(tagName = 'div') {
    this.tagName = tagName;
    this.listeners = {};
    this._innerHTML = '';
    this.value = '';
    this.textContent = '';
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(val) {
    this._innerHTML = String(val);
  }

  addEventListener(event, fn) {
    this.listeners[event] = this.listeners[event] || [];
    this.listeners[event].push(fn);
  }

  trigger(event, eventObj = {}) {
    for (const fn of this.listeners[event] || []) {
      fn(eventObj);
    }
  }

  querySelector(selector) {
    // Minimal selector matcher for unit test
    if (selector === '#run-view-refresh-btn') {
      const btn = new MinimalShimElement('button');
      btn.textContent = 'Refresh';
      this._refreshBtn = this._refreshBtn || btn;
      return this._refreshBtn;
    }
    if (selector === '#run-tree-path-input') {
      const input = new MinimalShimElement('input');
      // Extract value from innerHTML if present
      const m = /id="run-tree-path-input"[^>]*value="([^"]*)"/.exec(this._innerHTML);
      input.value = m ? m[1] : '';
      this._pathInput = this._pathInput || input;
      return this._pathInput;
    }
    return null;
  }
}

test('mountRunView: initializes with defaultPath and fetches run data', async () => {
  const container = new MinimalShimElement('section');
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
    defaultPath: '/Users/anthony/Projects/docs/runs/my-plan',
    fetchJson: fakeFetchJson,
    autoRefreshIntervalMs: 0, // disable interval in this test
  });

  // Give microtasks a turn to run fetchJson
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.strictEqual(fetchedUrls.length, 1);
  assert.ok(fetchedUrls[0].includes(encodeURIComponent('/Users/anthony/Projects/docs/runs/my-plan')));
  assert.ok(container.innerHTML.includes('Task 1'), 'renders lane Task 1');
  assert.ok(container.innerHTML.includes('landed'), 'renders state landed');
  assert.ok(container.innerHTML.includes('my-board'), 'renders board url');
  assert.ok(container.innerHTML.includes('init'), 'renders log title');
  assert.strictEqual(instance.getPath(), '/Users/anthony/Projects/docs/runs/my-plan');

  instance.unmount();
  assert.strictEqual(container.innerHTML, '');
});

test('mountRunView: clicking refresh button re-fetches and updates HTML', async () => {
  const container = new MinimalShimElement('section');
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
    defaultPath: '/Users/anthony/Projects/docs/runs/test-plan',
    fetchJson: fakeFetchJson,
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.strictEqual(callCount, 1);
  assert.ok(container.innerHTML.includes('Run #1'));

  // Trigger refresh via the button
  const btn = container.querySelector('#run-view-refresh-btn');
  btn.trigger('click');

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.strictEqual(callCount, 2);
  assert.ok(container.innerHTML.includes('Run #2'));

  instance.unmount();
});

test('mountRunView: handles fetch error gracefully and shows error alert', async () => {
  const container = new MinimalShimElement('section');

  const failingFetchJson = async () => {
    throw new Error('run tree has no lanes directory');
  };

  const instance = mountRunView(container, {
    defaultPath: '/Users/anthony/Projects/docs/runs/missing',
    fetchJson: failingFetchJson,
    autoRefreshIntervalMs: 0,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(container.innerHTML.includes('role="alert"'), 'error alert container rendered');
  assert.ok(container.innerHTML.includes('run tree has no lanes directory'), 'error message displayed');

  instance.unmount();
});

test('hygiene: run-view.js contains no em dash or en dash', () => {
  const content = fs.readFileSync(RUN_VIEW_JS_PATH, 'utf8');
  assert.ok(!content.includes(EM_DASH), 'run-view.js contains an em dash (U+2014)');
  assert.ok(!content.includes(EN_DASH), 'run-view.js contains an en dash (U+2013)');
});
