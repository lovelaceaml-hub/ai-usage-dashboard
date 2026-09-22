// @ts-check
// Load-time effects of the Lane Planner page's module graph
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md, Interfaces, "Load order and
// load-time effects"). Loading app.js must run exactly the effects it ran
// before the split, in the same order, and no more: document and window
// listeners, timers, fetch calls, localStorage reads and writes, and the
// dynamic imports of run-view.js and team-chart.js. The expected lists
// were recorded from the untouched graph at c92a186 into
// tests/fixtures/lane-planner-split/load-effects.json before any code
// moved. To re-record (only ever on an untouched graph):
//   LANE_PLANNER_RECORD_LOAD_EFFECTS=1 node --test tests/lane-planner-load-effects.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerFreshGraphHook, setResolutionListener, SPLIT_MODULES } from './helpers/lane-planner-fresh-graph.mjs';

registerFreshGraphHook();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LANE_PLANNER_DIR = path.join(ROOT, 'dashboard/lane-planner');
const APP_URL = pathToFileURL(path.join(LANE_PLANNER_DIR, 'app.js')).href;
const FIXTURE = path.join(ROOT, 'tests/fixtures/lane-planner-split/load-effects.json');
const DYNAMIC_ONLY = ['run-view.js', 'team-chart.js'];

// Real timers and globals, kept before any stub replaces them.
const realSetImmediate = globalThis.setImmediate;
const saved = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  fetch: globalThis.fetch,
};

const nameOf = (url) => path.basename(new URL(url).pathname);
const describeTarget = (target) => (typeof target === 'function' ? 'function' : typeof target);

/** Installs an instrumented stand-in for the browser globals app.js's graph
 * touches while it loads (the same minimal shape as the page test's
 * installMinimalDom: every element query finds nothing), recording every
 * effect into `effects`. Timers are recorded, never run. */
function installInstrumentedGlobals(effects, search) {
  const record = (entry) => effects.push(entry);
  const element = () => ({
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, hasAttribute() { return false; },
    appendChild() {}, removeChild() {}, remove() {},
    addEventListener(type) { record(`element.addEventListener ${type}`); },
    removeEventListener(type) { record(`element.removeEventListener ${type}`); },
    style: {}, focus() {}, blur() {},
  });
  globalThis.document = /** @type {any} */ ({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: element,
    createTextNode: () => ({}),
    addEventListener(type, fn) { record(`document.addEventListener ${type} ${describeTarget(fn)}`); },
    removeEventListener(type) { record(`document.removeEventListener ${type}`); },
    activeElement: null,
    body: { appendChild() {}, removeChild() {}, contains: () => false },
    documentElement: {
      setAttribute(name, value) { record(`documentElement.setAttribute ${name} ${value}`); },
      removeAttribute(name) { record(`documentElement.removeAttribute ${name}`); },
    },
  });
  globalThis.window = /** @type {any} */ ({
    location: { search, origin: 'http://127.0.0.1' },
    addEventListener(type) { record(`window.addEventListener ${type}`); },
    removeEventListener(type) { record(`window.removeEventListener ${type}`); },
  });
  globalThis.localStorage = /** @type {any} */ ({
    _data: new Map(),
    getItem(k) { record(`localStorage.getItem ${k}`); return this._data.has(k) ? this._data.get(k) : null; },
    setItem(k, v) { record(`localStorage.setItem ${k}`); this._data.set(k, String(v)); },
    removeItem(k) { record(`localStorage.removeItem ${k}`); this._data.delete(k); },
  });
  let nextTimer = 1;
  globalThis.setTimeout = /** @type {any} */ ((fn, ms) => { record(`setTimeout ${ms}`); return nextTimer++; });
  globalThis.clearTimeout = /** @type {any} */ (() => { record('clearTimeout'); });
  globalThis.setInterval = /** @type {any} */ ((fn, ms) => { record(`setInterval ${ms} ${fn && fn.name ? fn.name : 'anonymous'}`); return nextTimer++; });
  globalThis.clearInterval = /** @type {any} */ (() => { record('clearInterval'); });
  globalThis.fetch = /** @type {any} */ ((url, opts) => {
    record(`fetch ${(opts && opts.method) || 'GET'} ${url}`);
    return Promise.reject(new Error('network disabled in the load-effects test'));
  });
}

function restoreGlobals() {
  Object.assign(globalThis, saved);
}

/** Loads a fresh copy of the whole split graph and returns what it did. */
async function loadGraph(search) {
  const effects = [];
  const siblings = new Set();
  installInstrumentedGlobals(effects, search);
  const token = `load-effects-${Date.now()}-${Math.random()}`;
  setResolutionListener(({ parent, url }) => {
    if (!url.includes('/dashboard/lane-planner/') || !parent.includes('/dashboard/lane-planner/')) return;
    if (!new URL(parent).search.includes(token)) return;
    const name = nameOf(url);
    if (SPLIT_MODULES.includes(name)) return;
    siblings.add(name);
    if (DYNAMIC_ONLY.includes(name)) effects.push(`import ./${name}`);
  });
  try {
    await import(`${APP_URL}?t=${token}`);
    // boot() is async and not awaited by the module: let its promise
    // chain settle (timers never fire here; they are only recorded).
    for (let k = 0; k < 20; k += 1) await new Promise((resolve) => realSetImmediate(resolve));
  } finally {
    setResolutionListener(null);
    restoreGlobals();
  }
  return { effects, modulesLoaded: [...siblings].sort() };
}

test('run-view.js and team-chart.js are only ever imported dynamically, so each resolution of them is the dynamic import', () => {
  for (const name of SPLIT_MODULES) {
    const file = path.join(LANE_PLANNER_DIR, name);
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const dyn of DYNAMIC_ONLY) {
      const staticImport = new RegExp(`^\\s*import\\s[^;]*from\\s*['"]\\./${dyn.replace('.', '\\.')}['"]`, 'm');
      assert.ok(!staticImport.test(src), `${name} imports ./${dyn} statically`);
    }
  }
});

test('loading the page graph runs exactly the recorded load-time effects, in mock and in live mode', async () => {
  const recorded = {
    baseline: 'c92a186',
    note: 'Recorded from the untouched app.js graph before any split move. Do not re-record after code has moved.',
    mock: await loadGraph('?mock=1'),
    live: await loadGraph(''),
  };
  if (process.env.LANE_PLANNER_RECORD_LOAD_EFFECTS === '1') {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
    fs.writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 2)}\n`);
  }
  const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(recorded.mock, expected.mock, 'mock-mode load effects changed');
  assert.deepEqual(recorded.live, expected.live, 'live-mode load effects changed');
  // Sanity: the fixture really covers the known effects, so an empty
  // recording can never pass.
  assert.ok(expected.mock.effects.includes('import ./run-view.js'));
  assert.ok(expected.mock.effects.includes('import ./team-chart.js'));
  assert.ok(expected.mock.effects.some((e) => e.startsWith('document.addEventListener keydown')));
  assert.ok(expected.mock.effects.some((e) => e.startsWith('setInterval 60000 pollStatus')));
  assert.ok(expected.live.effects.includes('fetch GET /api/status'));
  assert.ok(!expected.mock.effects.some((e) => e.startsWith('fetch ')), 'mock mode never calls fetch');
});
