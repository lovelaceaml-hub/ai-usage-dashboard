// @ts-check
// Behavior tests for dashboard/tabs/results.js (decision 4: drive the real
// module, not source-text regexes). The tab renders by setting innerHTML on
// the shared panel and binds delegated listeners on its own root, so the
// stub below only has to behave like a panel and a root: it keeps the HTML,
// hands back one root per paint with fresh listeners, and reads the price
// boxes' values out of the painted HTML the way a browser would.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderResults, resetResultsTabForTests, buildResultsHtml, readPriceInputs,
  formatMinutes, formatUsd, formatPct, orderHelperRows, groupJobCount,
} from '../dashboard/tabs/results.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/results-tab/results-30d.json'), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(FIXTURE));

function makePanel() {
  let html = '';
  let root = null;
  const panel = {
    paints: 0,
    get innerHTML() { return html; },
    set innerHTML(value) {
      html = String(value);
      panel.paints += 1;
      root = html.includes('data-results-root') ? makeRoot(html) : null;
    },
    querySelector(sel) {
      if (sel === '[data-results-root]') return root;
      return null;
    },
    get root() { return root; },
  };
  return panel;
}

function makeRoot(html) {
  const listeners = {};
  const inputs = {};
  for (const m of html.matchAll(/data-rs-price="(\w+)" value="([^"]*)"/g)) {
    inputs[m[1]] = { value: m[2] };
  }
  return {
    listeners,
    inputs,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    querySelector(sel) {
      const m = /data-rs-price="(\w+)"/.exec(sel);
      return m ? inputs[m[1]] || null : null;
    },
    fire(type, target) {
      const event = { target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      for (const fn of listeners[type] || []) fn(event);
      return event;
    },
  };
}

const daysButton = (days) => ({
  closest: (sel) => (sel === '[data-rs-days]' ? { getAttribute: () => String(days) } : null),
});
const projectSelect = (value) => ({ hasAttribute: (a) => a === 'data-rs-project', value });
const priceInput = (key, value) => ({ getAttribute: (a) => (a === 'data-rs-price' ? key : null), value });

const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };

let calls;
let responder;
const realFetch = globalThis.fetch;

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  resetResultsTabForTests();
  calls = [];
  responder = () => jsonResponse(200, clone());
  globalThis.fetch = /** @type {any} */ (async (url, opts) => {
    calls.push({ url: String(url), opts: opts || {} });
    return responder(String(url), opts || {});
  });
});

afterEach(() => { globalThis.fetch = realFetch; });

const getCalls = () => calls.filter((c) => !c.opts.method || c.opts.method === 'GET');

test('renders the fixture: sections, groups in order, honesty marks and prices', async () => {
  const panel = makePanel();
  await renderResults(panel);
  const html = panel.innerHTML;

  assert.equal(getCalls()[0].url, '/api/results?days=30&project=all');
  assert.match(html, /Helper jobs/);
  assert.match(html, /Everyday chats/);
  assert.match(html, /Your plan prices/);

  const order = ['Building', 'Reviewing', 'Exploring'].map((t) => html.indexOf(`>${t} <span`));
  assert.ok(order.every((i) => i > 0), 'each job type with rows has a heading');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'job types appear in the plan order');
  assert.doesNotMatch(html, /Writing docs/, 'an empty job type is left out');

  // Building: Luna all (16) + Opus 3 + Gemini 7, effort lines not double counted.
  assert.match(html, /Building <span class="rs-group__count">26 jobs<\/span>/);
  assert.match(html, /not enough data yet \(3\)/, 'under 5 jobs shows the count, not a rate');
  assert.match(html, /not enough data yet \(4\)/);
  assert.match(html, /data-mark="at-most">at most<\/span> \$0\.22/, 'upper-bound dollars say at most');
  assert.match(html, /data-mark="about">about<\/span> 0\.3%/, 'weekly share carries about');
  assert.match(html, /effort not recorded/);
  assert.match(html, /all efforts/);
  assert.match(html, /usage logged for 11 of 12 jobs/);
  assert.match(html, /Problems found/);
  assert.match(html, /<td data-label="Problems found"><span class="rs-val">44%<\/span><\/td>/);
  assert.match(html, /<td data-label="First try"><span class="rs-val">80%<\/span><\/td>/);
  assert.match(html, /Some older log entries are missing details \(usage for 9 jobs, effort for 7, time for 6\)/);
  assert.match(html, /4 log entries were left out/);

  // Chats: dollars, null weekly share, and the note about all projects.
  assert.match(html, /\$142\.50/);
  assert.match(html, /<td data-label="Weekly limit used"><span class="rs-val"><span class="rs-mark" data-mark="not-recorded">not recorded<\/span><\/span><\/td>/);
  assert.match(html, /Chats cover all projects; the project filter applies to helper jobs only\./);

  // Prices box and the today's-prices line.
  assert.match(html, /data-rs-price="claude" value="200"/);
  assert.match(html, /data-rs-price="antigravity" value="19.99"/);
  assert.match(html, /Every month is priced at today's prices/);

  // Project filter lists every project, none hidden.
  assert.match(html, /<option value="worship-duty">worship-duty<\/option>/);
  assert.match(html, /<option value="study-rooms">study-rooms<\/option>/, 'every project the API returns is listed');

  // No em dash or en dash in anything the tab draws.
  assert.doesNotMatch(html, /[\u2013\u2014]|&mdash;|&ndash;/);
});

test('the all-efforts line leads its model and effort lines follow', () => {
  const rows = orderHelperRows([
    { model: 'a', effort: 'high', jobs: 2 },
    { model: 'b', effort: null, jobs: 1 },
    { model: 'a', effort: 'all', jobs: 5 },
    { model: 'a', effort: 'low', jobs: 3 },
  ]);
  assert.deepEqual(rows.map((r) => `${r.model}:${r.effort}`), ['a:all', 'a:high', 'a:low', 'b:null']);
  assert.equal(groupJobCount(rows), 6, 'model a counted once from its total, b added');
});

test('route missing, network down, or an unexpected body shows the calm not-available state', async () => {
  for (const make of [
    () => jsonResponse(404, { error: 'not found' }),
    () => { throw new TypeError('fetch failed'); },
    () => jsonResponse(200, { something: 'else' }),
  ]) {
    resetResultsTabForTests();
    responder = make;
    const panel = makePanel();
    await renderResults(panel);
    assert.match(panel.innerHTML, /Results are not available yet/);
    assert.doesNotMatch(panel.innerHTML, /hit a snag|error/i);
  }
});

test('the 30s poll re-render neither refetches nor repaints (typed prices survive)', async () => {
  const panel = makePanel();
  await renderResults(panel);
  const paints = panel.paints;
  panel.root.fire('input', priceInput('claude', '150'));
  await renderResults(panel);
  await renderResults(panel);
  assert.equal(getCalls().length, 1);
  assert.equal(panel.paints, paints);
});

test('changing the day switch refetches and re-renders that period', async () => {
  const panel = makePanel();
  await renderResults(panel);
  responder = (url) => {
    const body = clone();
    body.window.days = 7;
    body.chats.rows[0].sessions = 777;
    return jsonResponse(200, url.includes('days=7') ? body : clone());
  };
  panel.root.fire('click', daysButton(7));
  await flush();
  assert.equal(getCalls().at(-1).url, '/api/results?days=7&project=all');
  assert.match(panel.innerHTML, /data-rs-days="7" aria-pressed="true"/);
  assert.match(panel.innerHTML, /<td data-label="Chats"><span class="rs-val">777<\/span><\/td>/);

  // Going back to 30 uses the still-fresh copy instead of fetching again.
  panel.root.fire('click', daysButton(30));
  await flush();
  assert.equal(getCalls().length, 2);
  assert.match(panel.innerHTML, /data-rs-days="30" aria-pressed="true"/);
});

test('changing the project filter refetches with that project', async () => {
  const panel = makePanel();
  await renderResults(panel);
  responder = (url) => {
    const body = clone();
    if (url.includes('project=worship-duty')) body.helperJobs.groups = [body.helperJobs.groups[1]];
    return jsonResponse(200, body);
  };
  panel.root.fire('change', projectSelect('worship-duty'));
  await flush();
  assert.equal(getCalls().at(-1).url, '/api/results?days=30&project=worship-duty');
  assert.match(panel.innerHTML, /<option value="worship-duty" selected>/);
  assert.doesNotMatch(panel.innerHTML, />Building </);
  assert.match(panel.innerHTML, />Reviewing </);
});

test('Save sends a guarded PUT, then refetches so the dollar column updates', async () => {
  const panel = makePanel();
  await renderResults(panel);
  let saved = null;
  responder = (url, opts) => {
    if (opts.method === 'PUT') {
      saved = JSON.parse(opts.body);
      return jsonResponse(200, { ok: true });
    }
    const body = clone();
    if (saved) {
      body.prices = { ...body.prices, ...saved, source: 'edited' };
      body.chats.rows[0].usd = 106.88;
    }
    return jsonResponse(200, body);
  };
  panel.root.fire('input', priceInput('claude', '150'));
  const submit = panel.root.fire('submit', {});
  assert.equal(submit.defaultPrevented, true);
  await flush();

  const put = calls.find((c) => c.opts.method === 'PUT');
  assert.ok(put, 'a PUT was sent');
  assert.equal(put.url, '/api/results/prices');
  assert.equal(put.opts.headers['content-type'], 'application/json');
  assert.equal(put.opts.headers['x-lane-planner'], '1');
  assert.deepEqual(JSON.parse(put.opts.body), { claude: 150, codex: 100, antigravity: 19.99 });

  assert.equal(getCalls().length, 2, 'results fetched again after saving');
  assert.match(panel.innerHTML, /\$106\.88/);
  assert.doesNotMatch(panel.innerHTML, /\$142\.50/);
  assert.match(panel.innerHTML, /data-rs-price="claude" value="150"/);
  assert.match(panel.innerHTML, /Using the prices you saved\./);
  assert.match(panel.innerHTML, /Saved\. Dollar figures now use these prices\./);
});

test('Save refuses an out-of-range price without calling the server', async () => {
  const panel = makePanel();
  await renderResults(panel);
  panel.root.fire('input', priceInput('codex', '20000'));
  panel.root.fire('submit', {});
  await flush();
  assert.equal(calls.filter((c) => c.opts.method === 'PUT').length, 0);
  assert.match(panel.innerHTML, /data-kind="error"[^>]*>Each price must be a number from 0 to 10,000 dollars\. Check the Codex price\./);
});

test('a Save blocked by the write guard says so plainly and keeps the typed value', async () => {
  const panel = makePanel();
  await renderResults(panel);
  responder = (url, opts) => (opts.method === 'PUT'
    ? jsonResponse(403, { error: 'cross-site request blocked' })
    : jsonResponse(200, clone()));
  panel.root.fire('input', priceInput('antigravity', '25'));
  panel.root.fire('submit', {});
  await flush();
  assert.match(panel.innerHTML, /Saving prices was blocked by the dashboard(?:'|&#39;)s safety check\. Reload the page and try again\./);
  assert.doesNotMatch(panel.innerHTML, /cross-site request blocked/);
  assert.match(panel.innerHTML, /data-rs-price="antigravity" value="25"/);
});

test('a fetch that lands after the user switched tabs does not draw over the other tab', async () => {
  const panel = makePanel();
  let release;
  responder = () => new Promise((resolve) => { release = () => resolve(jsonResponse(200, clone())); });
  const pending = renderResults(panel);
  panel.innerHTML = '<div>Advisor tab</div>';
  release();
  await pending;
  assert.equal(panel.innerHTML, '<div>Advisor tab</div>');
  // Coming back paints the data that arrived meanwhile without a new fetch.
  await renderResults(panel);
  assert.equal(getCalls().length, 1);
  assert.match(panel.innerHTML, /Helper jobs/);
});

test('names from the data are escaped', () => {
  const data = clone();
  data.helperJobs.groups[0].rows[0].model = '<img src=x onerror=alert(1)>';
  data.projects = ['<b>proj</b>'];
  const html = buildResultsHtml({ status: 'ready', at: 0, data });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<b>proj<\/b>/);
});

test('formatters and price checks', () => {
  assert.equal(formatMinutes(null), null);
  assert.equal(formatMinutes(0.4), 'under 1 min');
  assert.equal(formatMinutes(6.1), '6 min');
  assert.equal(formatMinutes(95), '1 h 35 min');
  assert.equal(formatUsd(0.41), '$0.41');
  assert.equal(formatUsd(0.004), 'under $0.01');
  assert.equal(formatUsd(1234.4), '$1,234');
  assert.equal(formatUsd(undefined), null);
  assert.equal(formatPct(0.3), '0.3%');
  assert.equal(formatPct(0.04), '0.04%');
  assert.equal(formatPct(61), '61%');
  assert.equal(formatPct(null), null);
  assert.deepEqual(readPriceInputs({ claude: '200', codex: '0', antigravity: '19.99' }).values,
    { claude: 200, codex: 0, antigravity: 19.99 });
  for (const bad of ['', 'abc', '-1', '10000.01']) {
    assert.ok(readPriceInputs({ claude: bad, codex: '1', antigravity: '1' }).error, `refuses "${bad}"`);
  }
});

test('a results fetch that started before a price save cannot bring back pre-save dollars', async () => {
  const panel = makePanel();
  await renderResults(panel);
  let releaseOld;
  let saved = false;
  let firstSevenDay = true;
  responder = (url, opts) => {
    if (opts.method === 'PUT') { saved = true; return jsonResponse(200, { ok: true }); }
    if (url.includes('days=7') && firstSevenDay) {
      firstSevenDay = false;
      return new Promise((resolve) => { releaseOld = () => resolve(jsonResponse(200, clone())); });
    }
    const body = clone();
    if (saved) body.chats.rows[0].usd = 106.88;
    return jsonResponse(200, body);
  };
  panel.root.fire('click', daysButton(7)); // the old load starts and hangs
  await flush();
  for (const [key, value] of [['claude', '150'], ['codex', '100'], ['antigravity', '19.99']]) {
    panel.root.fire('input', priceInput(key, value));
  }
  panel.root.fire('submit', {});
  await flush();
  assert.match(panel.innerHTML, /\$106\.88/, 'the post-save fetch landed');
  releaseOld();
  await flush();
  assert.match(panel.innerHTML, /\$106\.88/);
  assert.doesNotMatch(panel.innerHTML, /\$142\.50/, 'the pre-save result was dropped');
  // Re-rendering from the cache still shows the post-save figures.
  await renderResults(panel);
  assert.doesNotMatch(panel.innerHTML, /\$142\.50/);
});

// Contrast: every colour the Results honesty marks use must reach 4.5:1
// against every surface they sit on (page, card, raised rows) in both themes.
function tokenBlock(css, startMarker) {
  const start = css.indexOf(startMarker);
  const end = css.indexOf('}', start);
  const out = {};
  for (const m of css.slice(start, end).matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2];
  return out;
}
function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('Results honesty marks reach 4.5:1 contrast in light and dark', () => {
  const tokens = readFileSync(path.join(__dirname, '../design/tokens.css'), 'utf8');
  const style = readFileSync(path.join(__dirname, '../dashboard/style.css'), 'utf8');
  const themes = { light: tokenBlock(tokens, ':root {'), dark: tokenBlock(tokens, '[data-theme="dark"] {') };
  const results = style.slice(style.indexOf('/* ---- Results tab'));
  const markRules = [...results.matchAll(/([^{}]*\.rs-(?:mark|sub|effort|group__count)[^{}]*)\{([^}]*)\}/g)];
  const colors = new Set();
  for (const [, , body] of markRules) {
    const m = /(?:^|;|\s)color:\s*var\((--[\w-]+)\)/.exec(body);
    if (m) colors.add(m[1]);
  }
  assert.ok(colors.size > 0, 'found the mark colours');
  for (const [name, t] of Object.entries(themes)) {
    for (const fg of colors) {
      for (const bg of ['--bg', '--surface', '--surface-raised']) {
        assert.ok(t[fg] && t[bg], `${name} has ${fg} and ${bg}`);
        const ratio = contrast(t[fg], t[bg]);
        assert.ok(ratio >= 4.5, `${name}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
});
