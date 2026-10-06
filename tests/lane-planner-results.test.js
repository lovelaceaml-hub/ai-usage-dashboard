// @ts-check
// Results plan 2026-10 (docs/PLAN-2026-10-RESULTS-TAB.md), Lane 3: the
// Lane Planner's current model catalog, retired models in saved or
// imported plans, and the track-record badges built from GET
// /api/results. Behavior tests only: they call the catalog and rules
// functions directly and drive the real page modules in plain Node
// against a small fake DOM, the same way the other lane-planner tests do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  MODELS,
  RETIRED_MODELS,
  ALL_MODELS,
  DEFAULTS,
  TEAM_DEFAULTS,
  PRESETS,
  findModel,
  isRetiredModel,
  modelDisplayLabel,
  pickerModels,
} from '../dashboard/lane-planner/catalog.js';
import { checkLayout, trackRecordFor, JOB_TYPE_FOR_ROLE } from '../dashboard/lane-planner/rules.js';
import { parsePlanLanes, renderNewPlan } from '../dashboard/lane-planner/generator.js';
import { registerFreshGraphHook } from './helpers/lane-planner-fresh-graph.mjs';

registerFreshGraphHook();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LP_DIR = path.join(ROOT, 'dashboard/lane-planner');
const RESULTS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/lane-planner-results/results-30d.json'), 'utf8'));

const CURRENT_IDS = ['opus-5-5', 'gpt-6-luna', 'gpt-6.1-sol', 'gpt-6-astra', 'gemini-3.8-flash'];
const RETIRED_IDS = [
  'fable-5-1', 'opus-5', 'sonnet-5', 'haiku-4-5',
  'gpt-5.6-luna', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.3-codex-spark', 'gemini-3.1-pro',
];

// ---------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------

test('the catalog offers exactly the routing table\'s current models', () => {
  assert.deepEqual(MODELS.map((m) => m.id), CURRENT_IDS);
  assert.deepEqual(MODELS.map((m) => m.label), ['Opus 5.5', 'GPT-6 Luna', 'GPT-6.1 Sol', 'GPT-6 Astra', 'Gemini 3.8 Flash']);
  assert.deepEqual(MODELS.map((m) => m.provider), ['claude', 'codex', 'codex', 'codex', 'antigravity']);
  for (const m of MODELS) assert.equal(m.retired, false, `${m.id} must not be retired`);
  // Opus 5.5 is the one Claude model: it can fill every role, coordinator included.
  assert.deepEqual([...findModel('opus-5-5').allowedRoles].sort(),
    ['coordinator', 'critic', 'integration', 'researcher', 'reviewer', 'writer']);
  // Gemini writes, Claude reviews.
  assert.ok(!findModel('gemini-3.8-flash').allowedRoles.includes('reviewer'));
});

test('findModel still resolves every retired id (pool-preflight.mjs relies on it), marked retired', () => {
  assert.deepEqual(RETIRED_MODELS.map((m) => m.id), RETIRED_IDS);
  for (const id of RETIRED_IDS) {
    const model = findModel(id);
    assert.ok(model, `findModel('${id}') must still resolve`);
    assert.equal(model.retired, true);
    assert.equal(isRetiredModel(id), true);
    assert.ok(Array.isArray(model.poolKeys) && model.poolKeys.length === 2, `${id} keeps its pool keys`);
  }
  assert.equal(findModel('sonnet-5').label, 'Sonnet 5');
  assert.equal(findModel('made-up-model'), null);
  assert.equal(isRetiredModel('opus-5-5'), false);
  assert.equal(isRetiredModel('made-up-model'), false);
  assert.equal(ALL_MODELS.length, CURRENT_IDS.length + RETIRED_IDS.length);
});

test('no default, team default or preset names a retired model', () => {
  const named = [
    DEFAULTS.reviewer.modelId,
    DEFAULTS.completionReviewer.modelId,
    DEFAULTS.coordinator.modelId,
    DEFAULTS.writerFallback.modelId,
    TEAM_DEFAULTS.review.modelId,
  ];
  for (const preset of PRESETS) {
    for (const lane of preset.lanes) {
      if (lane.modelId) named.push(lane.modelId);
      if (lane.fallback) named.push(lane.fallback.modelId);
      if (lane.completionReviewer) named.push(lane.completionReviewer.modelId);
    }
  }
  for (const id of named) assert.ok(CURRENT_IDS.includes(id), `${id} is not a current model`);
  assert.ok(DEFAULTS.hygiene.startsWith('gemini-3.8-flash'));
  assert.deepEqual(DEFAULTS.writerFallback, { modelId: 'gemini-3.8-flash', effort: 'high' });
});

test('pickerModels offers current cards, adds a retired card only when it is the current choice, and filters by role', () => {
  assert.deepEqual(pickerModels(null).map((m) => m.id), CURRENT_IDS);
  assert.deepEqual(pickerModels('gpt-6-luna').map((m) => m.id), CURRENT_IDS);
  assert.deepEqual(pickerModels('sonnet-5').map((m) => m.id), [...CURRENT_IDS, 'sonnet-5']);
  assert.deepEqual(pickerModels(null, 'coordinator').map((m) => m.id), ['opus-5-5']);
  assert.deepEqual(pickerModels('fable-5-1', 'coordinator').map((m) => m.id), ['opus-5-5', 'fable-5-1']);
  assert.equal(modelDisplayLabel(findModel('sonnet-5')), 'Sonnet 5 (retired)');
  assert.equal(modelDisplayLabel(findModel('opus-5-5')), 'Opus 5.5');
});

// ---------------------------------------------------------------------
// Retired models in imported plans (pure parser)
// ---------------------------------------------------------------------

test('an imported plan naming retired models keeps them as written, never swapped and never unrecognized', () => {
  const plan = [
    '# Old plan',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Attack this plan',
    'Setup: Opus 5 · high · Lane: Claude · Review: none',
    'Worktree: none (read-only)',
    'Depends on: none',
    'Agents: none',
    'Reviewers: none',
    'Hygiene: none (read-only critic lane)',
    '',
    '### Lane 1: Build',
    'Setup: Sonnet 5 · high (fallback: Haiku 4.5 · low) · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/old/L1',
    'Depends on: L0',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
  ].join('\n');
  const parsed = parsePlanLanes(plan);
  assert.deepEqual(parsed.warnings, []);
  const [l0, l1] = parsed.lanes;
  assert.equal(l0.modelId, 'opus-5', '"Opus 5" must stay the retired Opus 5, not become Opus 5.5');
  assert.equal(l1.modelId, 'sonnet-5');
  assert.deepEqual(l1.fallback, { modelId: 'haiku-4-5', effort: 'low' });
  assert.equal(l1.reviewer.modelId, 'opus-5');
  assert.ok(!l1.unresolved);
  const warnings = checkLayout({ lanes: parsed.lanes }, { providers: {} });
  const retired = warnings.filter((w) => w.code === 'model-retired').map((w) => w.slotId).sort();
  assert.deepEqual(retired, ['L0', 'L1', 'L1', 'L1:reviewer']);
});

test('a plan written with Opus 5.5 reads back as Opus 5.5', () => {
  const layout = {
    schemaVersion: 1, title: 'New', planId: 'new-plan', targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new', existingPlanPath: null, runner: 'coordinator', coordinator: { modelId: 'opus-5-5' },
    lanes: [
      { id: 'L0', role: 'critic', title: 'Attack this plan', modelId: 'gpt-6-astra', effort: 'high', readOnly: true, dependsOn: [] },
      { id: 'L1', role: 'writer', title: 'Build', modelId: 'gpt-6-luna', effort: 'high', fallback: { ...DEFAULTS.writerFallback },
        reviewer: { modelId: 'opus-5-5', effort: 'high' }, ownedPaths: ['/tmp/x.js'], dependsOn: [] },
      { id: 'L2', role: 'integration', title: 'Integration', modelId: 'opus-5-5', effort: 'high',
        completionReviewer: { modelId: 'opus-5-5', effort: 'high' }, hygiene: DEFAULTS.hygiene, dependsOn: ['L0', 'L1'] },
    ],
    overrides: [],
  };
  const text = renderNewPlan(layout);
  assert.ok(!/Haiku|Sonnet|Fable/.test(text), 'a fresh plan names no retired Claude model');
  assert.ok(text.includes('Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback: the Opus 5.5 controller does it itself)'));
  const parsed = parsePlanLanes(text);
  assert.deepEqual(parsed.lanes.map((l) => l.modelId), ['gpt-6-astra', 'gpt-6-luna', 'opus-5-5']);
  assert.equal(parsed.lanes[1].reviewer.modelId, 'opus-5-5');
  assert.deepEqual(parsed.lanes[1].fallback, { modelId: 'gemini-3.8-flash', effort: 'high' });
});

test('Opus 5.5 reviewed by a fresh Opus 5.5 raises no writer-grades-self and no fan-out warning; other identical pairs still warn', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'opus-5-5' } },
      { id: 'L2', role: 'researcher', modelId: 'opus-5-5' },
      { id: 'L3', role: 'writer', modelId: 'gemini-3.8-flash', reviewer: { modelId: 'gemini-3.8-flash' } },
      { id: 'L4', role: 'integration', modelId: DEFAULTS.coordinator.modelId, completionReviewer: { ...DEFAULTS.completionReviewer } },
    ],
  };
  const warnings = checkLayout(layout, { providers: {} });
  for (const id of ['L1', 'L4']) {
    assert.ok(!warnings.some((w) => w.slotId === id && w.code === 'writer-grades-self'), id);
  }
  assert.ok(!warnings.some((w) => w.code === 'fanout-on-opus-or-fable'));
  assert.ok(warnings.some((w) => w.slotId === 'L3' && w.code === 'writer-grades-self'));
  for (const w of warnings) assert.ok(!/Luna or Gemini/.test(w.message), w.message);
});

test('an Opus 5.5 writer gets no default fallback (it waits for the Claude reset); a Codex writer gets Gemini 3.8 Flash', async () => {
  const page = await freshPage();
  assert.equal(page.app.defaultFallbackFor('writer', 'opus-5-5', null), null);
  assert.deepEqual(page.app.defaultFallbackFor('writer', 'gpt-6-luna', null), { modelId: 'gemini-3.8-flash', effort: 'high' });
});

// ---------------------------------------------------------------------
// trackRecordFor (pure, against the settled /api/results fixture)
// ---------------------------------------------------------------------

test('badge with data: a writer shows first try %, typical time and dollars per finished job', () => {
  const badge = trackRecordFor(RESULTS, 'gpt-6-luna', 'high', 'writer');
  assert.equal(badge.state, 'data');
  assert.equal(badge.jobType, 'build');
  assert.equal(badge.jobs, 12);
  assert.equal(badge.text, 'Passed first try 80% · typically 6.1 min · $0.41 per finished job');
  assert.match(badge.title, /GPT-6 Luna building, last 30 days \(high\): 12 jobs/);
});

test('badge with data: reviewers and critics show problems found % from the reviewing group', () => {
  const reviewer = trackRecordFor(RESULTS, 'opus-5-5', 'high', 'reviewer');
  assert.equal(reviewer.state, 'data');
  assert.equal(reviewer.jobType, 'review');
  assert.equal(reviewer.text, 'Found problems 40% · typically 8.4 min · $1.12 per finished job');
  const critic = trackRecordFor(RESULTS, 'opus-5-5', 'high', 'critic');
  assert.equal(critic.text, reviewer.text);
  assert.equal(JOB_TYPE_FOR_ROLE.researcher, 'explore');
});

test('badge with data: a researcher reads the exploring group, and an upper-bound cost says "at most"', () => {
  const badge = trackRecordFor(RESULTS, 'gemini-3.8-flash', 'high', 'researcher');
  assert.equal(badge.state, 'data');
  assert.equal(badge.text, 'Passed first try 97% · typically 2.2 min · at most $0.01 per finished job');
});

test('badge with data: a Gemini row logged with its effort in the name matches the slot effort', () => {
  const badge = trackRecordFor(RESULTS, 'gemini-3.8-flash', 'high', 'writer');
  assert.equal(badge.state, 'data');
  assert.equal(badge.jobs, 40);
  assert.equal(badge.text, 'Passed first try 75% · typically 3.5 min · at most $0.05 per finished job');
  // A different effort has no row: no borrowing from "high".
  assert.deepEqual(
    { state: trackRecordFor(RESULTS, 'gemini-3.8-flash', 'low', 'writer').state, jobs: trackRecordFor(RESULTS, 'gemini-3.8-flash', 'low', 'writer').jobs },
    { state: 'thin', jobs: 0 },
  );
});

test('badge with data: a thin row at the slot\'s effort gives way to the model\'s "all efforts" row', () => {
  // Opus 5.5 building: high has 1 job, effort not recorded has 19, all efforts has 20.
  const badge = trackRecordFor(RESULTS, 'opus-5-5', 'high', 'writer');
  assert.equal(badge.state, 'data');
  assert.equal(badge.jobs, 20);
  assert.equal(badge.text, 'Passed first try 89% · typically 21 min · $2.30 per finished job · all efforts');
  assert.match(badge.title, /Opus 5\.5 building, last 30 days \(all efforts\): 20 jobs/);
  // An effort with no row of its own uses the same "all efforts" row.
  assert.equal(trackRecordFor(RESULTS, 'opus-5-5', 'max', 'writer').jobs, 20);
});

test('badge with data: with no "all efforts" row, the row whose effort was not recorded is used, and says so', () => {
  const badge = trackRecordFor(RESULTS, 'opus-5-5', 'high', 'researcher');
  assert.equal(badge.state, 'data');
  assert.equal(badge.jobs, 7);
  assert.equal(badge.text, 'Passed first try 86% · typically 11 min · $1.50 per finished job · effort not recorded');
  assert.match(badge.title, /effort not recorded/);
});

test('badge choice: a rich row at the slot\'s own effort wins over "all efforts"', () => {
  const results = { window: { days: 30 }, helperJobs: { groups: [{ jobType: 'build', rows: [
    { model: 'gpt-6-luna', effort: 'all', jobs: 30, firstTryPct: 50, medianMinutes: 9, usdPerFinishedJob: 1, usdIsUpperBound: false, enoughData: true },
    { model: 'gpt-6-luna', effort: 'high', jobs: 6, firstTryPct: 100, medianMinutes: 5, usdPerFinishedJob: 0.5, usdIsUpperBound: false, enoughData: true },
  ] }] } };
  assert.equal(trackRecordFor(results, 'gpt-6-luna', 'high', 'writer').text, 'Passed first try 100% · typically 5 min · $0.50 per finished job');
});

test('not enough data: under 5 jobs shows "Not enough data yet (n)"', () => {
  const thinBuild = trackRecordFor(RESULTS, 'gpt-6-luna', 'xhigh', 'writer');
  assert.deepEqual({ state: thinBuild.state, jobs: thinBuild.jobs, text: thinBuild.text },
    { state: 'thin', jobs: 3, text: 'Not enough data yet (3)' });
  const thinReview = trackRecordFor(RESULTS, 'gpt-6.1-sol', 'high', 'reviewer');
  assert.equal(thinReview.text, 'Not enough data yet (4)');
});

test('not enough data: no row at all reads "Not enough data yet (0)", and never borrows an older version\'s numbers', () => {
  // GPT-5.6 Luna has 112 building jobs in the fixture; GPT-6 Luna at
  // medium has none. The card must not show the older model's numbers.
  const luna = trackRecordFor(RESULTS, 'gpt-6-luna', 'medium', 'writer');
  assert.deepEqual({ state: luna.state, text: luna.text }, { state: 'thin', text: 'Not enough data yet (0)' });
  const astra = trackRecordFor(RESULTS, 'gpt-6-astra', 'high', 'critic');
  assert.deepEqual({ state: astra.state, text: astra.text }, { state: 'thin', text: 'Not enough data yet (0)' });
});

test('API down or not yet loaded: no badge at all', () => {
  for (const results of [null, undefined, {}, { error: 'no route for GET /api/results' }, { helperJobs: {} }, { helperJobs: { groups: 'x' } }]) {
    assert.equal(trackRecordFor(results, 'gpt-6-luna', 'high', 'writer'), null, JSON.stringify(results));
  }
});

test('no badge for a retired model, an unknown model, or a role with no job type', () => {
  assert.equal(trackRecordFor(RESULTS, 'gpt-5.6-luna', 'high', 'writer'), null);
  assert.equal(trackRecordFor(RESULTS, 'sonnet-5', 'high', 'reviewer'), null);
  assert.equal(trackRecordFor(RESULTS, 'made-up', 'high', 'writer'), null);
  assert.equal(trackRecordFor(RESULTS, 'opus-5-5', 'high', 'integration'), null);
  assert.equal(trackRecordFor(RESULTS, 'opus-5-5', 'high', 'coordinator'), null);
});

// ---------------------------------------------------------------------
// The page, driven in plain Node against a fake DOM
// ---------------------------------------------------------------------

function fakeNode(tag) {
  const attrs = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    children: [],
    textContent: '',
    style: {},
    value: '',
    set innerHTML(v) { if (v === '') node.children = []; },
    get innerHTML() { return ''; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    toggleAttribute(k, on) { if (on) attrs.set(k, ''); else attrs.delete(k); },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) { node.children.push(child); return child; },
    removeChild(child) { node.children = node.children.filter((c) => c !== child); },
    remove() {},
    focus() {},
    blur() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return node;
}

function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}

function textOf(node) {
  return walk(node).map((n) => n.textContent || '').join(' ');
}

/** Installs the fake DOM and a fetch stub, then loads a fresh copy of the
 * page graph (app.js plus every split module, see the fresh-graph hook)
 * and the named split modules from that same graph. */
async function freshPage({ fetchImpl, elements = {} } = {}) {
  const registry = new Map(Object.entries(elements).map(([id, tag]) => [id, fakeNode(tag)]));
  const doc = {
    activeElement: null,
    getElementById: (id) => registry.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => fakeNode(tag),
    createTextNode: (text) => ({ textContent: String(text), children: [] }),
    addEventListener() {},
    removeEventListener() {},
    body: fakeNode('body'),
    documentElement: { setAttribute() {}, removeAttribute() {} },
  };
  globalThis.document = /** @type {any} */ (doc);
  globalThis.window = /** @type {any} */ ({ location: { search: '', origin: 'http://127.0.0.1' } });
  globalThis.localStorage = /** @type {any} */ ({
    _data: new Map(),
    getItem(k) { return this._data.has(k) ? this._data.get(k) : null; },
    setItem(k, v) { this._data.set(k, String(v)); },
    removeItem(k) { this._data.delete(k); },
  });
  const intervals = [];
  globalThis.setInterval = /** @type {any} */ ((fn) => { intervals.push(fn); return 0; });
  globalThis.clearInterval = /** @type {any} */ (() => {});
  const calls = [];
  globalThis.fetch = /** @type {any} */ (async (url, opts) => {
    calls.push(String(url));
    if (fetchImpl) return fetchImpl(String(url), opts);
    throw new Error('network disabled in this test');
  });
  const token = `results-${Date.now()}-${Math.random()}`;
  const load = (name) => import(`${pathToFileURL(path.join(LP_DIR, name)).href}?t=${token}`);
  const app = await load('app.js');
  // boot() is not awaited by the module; let its fetch chain settle.
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  return {
    app,
    calls,
    registry,
    pollStatus: () => intervals.find((fn) => fn.name === 'pollStatus')(),
    tray: await load('tray.js'),
    slot: await load('slot.js'),
    columns: await load('columns.js'),
    teamsStrip: await load('teams-strip.js'),
  };
}

const okJson = (json) => ({ ok: true, status: 200, json: async () => json });
const STATUS = { generatedAt: '2026-10-02T12:00:00Z', providers: {} };

test('the tray lists only the current models, never a retired one', async () => {
  const page = await freshPage({ elements: { 'model-tray': 'div' } });
  page.tray.renderTray();
  const tray = page.registry.get('model-tray');
  const labels = tray.children.map((card) => textOf(card.children[0]).trim());
  assert.deepEqual(labels, ['Opus 5.5', 'GPT-6 Luna', 'GPT-6.1 Sol', 'GPT-6 Astra', 'Gemini 3.8 Flash']);
  assert.ok(!/retired|Sonnet|Haiku|Fable|GPT-5|3\.1 Pro/.test(textOf(tray)));
});

test('a fresh board starts on current models only: coordinator, team review and completion reviewer are Opus 5.5', async () => {
  const page = await freshPage();
  assert.equal(page.app.state.coordinatorModelId, 'opus-5-5');
  assert.deepEqual(page.app.state.integration.completionReviewer, { modelId: 'opus-5-5', effort: 'high' });
  for (const team of page.app.state.teams) {
    if (team.review) assert.equal(team.review.modelId, 'opus-5-5');
  }
});

test('a saved layout naming retired models loads without a crash, keeps every name, marks it retired, and warns', async () => {
  const page = await freshPage();
  const saved = {
    schemaVersion: 2,
    title: 'Old saved layout',
    planId: 'old-saved-layout',
    targetDocsDir: '/Users/anthony/Projects/docs',
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      { id: 'L0', role: 'critic', title: 'Attack this plan', modelId: 'opus-5', effort: 'high', readOnly: true, dependsOn: [], teamId: 'all-lanes' },
      { id: 'L1', role: 'writer', title: 'Build', modelId: 'sonnet-5', effort: 'xhigh', fallback: { modelId: 'haiku-4-5', effort: 'low' },
        reviewer: { modelId: 'gpt-5.6-terra', effort: 'high' }, ownedPaths: ['/tmp/a.js'], dependsOn: [], teamId: 'all-lanes' },
      { id: 'L2', role: 'integration', title: 'Integration', modelId: 'fable-5-1', effort: 'high',
        completionReviewer: { modelId: 'opus-5', effort: 'high' }, hygiene: 'gemini-3.8-flash-low', dependsOn: ['L0', 'L1'], teamId: 'integration' },
    ],
    teams: [
      { id: 'all-lanes', name: 'All lanes', mandate: '', members: ['L0', 'L1'], review: { modelId: 'sonnet-5', effort: 'high' },
        loop: { maxRounds: 3, judge: null, stopOn: null }, handsTo: ['integration'], dependsOn: [] },
      { id: 'integration', name: 'Integration', mandate: '', members: ['L2'], review: null,
        loop: { maxRounds: 3, judge: null, stopOn: null }, handsTo: [], dependsOn: ['all-lanes'] },
    ],
    overrides: [],
  };
  assert.doesNotThrow(() => page.app.applySavedLayout(saved));
  const { state } = page.app;

  // Nothing was swapped.
  assert.equal(state.coordinatorModelId, 'fable-5-1');
  const writer = state.slots.writer.find((s) => s.assigned);
  assert.equal(writer.assigned.modelId, 'sonnet-5');
  assert.equal(writer.assigned.effort, 'xhigh');
  assert.deepEqual(writer.assigned.fallback, { modelId: 'haiku-4-5', effort: 'low' });
  assert.equal(writer.assigned.reviewer.modelId, 'gpt-5.6-terra');
  assert.equal(state.integration.completionReviewer.modelId, 'opus-5');

  // The layout the page builds still names them, and the rules warn.
  const layout = page.app.buildLayout();
  const warnings = checkLayout(layout, { providers: {} });
  const retired = warnings.filter((w) => w.code === 'model-retired');
  const writerLaneId = layout.lanes.find((l) => l.modelId === 'sonnet-5').id;
  assert.ok(retired.some((w) => w.slotId === writerLaneId && w.message.startsWith('Sonnet 5 is retired')));
  assert.ok(retired.some((w) => w.slotId === `${writerLaneId}:reviewer` && w.message.startsWith('GPT-5.6 Terra is retired')));
  assert.ok(retired.some((w) => w.message.startsWith('Haiku 4.5 is retired')));
  assert.ok(retired.some((w) => w.message.startsWith('Fable 5.1 is retired')));
  assert.ok(retired.some((w) => w.teamId === 'all-lanes'));

  // The slot shows the old name marked "retired", with the warning beside it.
  const slotNode = page.slot.renderSlot(writer, 'writer', warnings, writerLaneId);
  const shown = textOf(slotNode);
  assert.match(shown, /Sonnet 5 \(retired\)/);
  assert.match(slotNode.getAttribute('aria-label'), /writer slot, Sonnet 5 \(retired\)/);
  assert.match(shown, /GPT-5\.6 Terra \(retired\)/);
  assert.match(shown, /Sonnet 5 is retired, but lane L\d+ still names it/);
  const fallbackOptions = walk(slotNode).filter((n) => n.tagName === 'OPTION' && n.getAttribute('value') === 'haiku-4-5');
  assert.equal(fallbackOptions.length, 1, 'the retired fallback stays listed');
  assert.equal(fallbackOptions[0].hasAttribute('selected'), true, 'and stays selected');
  assert.equal(fallbackOptions[0].textContent, 'Haiku 4.5 (retired)');

  // The coordinator picker keeps Fable 5.1 visible and selected.
  const box = page.columns.renderIntegrationColumn(layout, warnings);
  const coordOption = walk(box).find((n) => n.tagName === 'OPTION' && n.getAttribute('value') === 'fable-5-1');
  assert.ok(coordOption, 'the retired coordinator is still offered');
  assert.equal(coordOption.textContent, 'Fable 5.1 (retired)');
  assert.equal(coordOption.hasAttribute('selected'), true);
  assert.match(textOf(box), /Opus 5 \(retired\)/);
});

test('an imported plan naming a retired model fills its slot with the old name rather than an "unrecognized" blank', async () => {
  const page = await freshPage();
  const plan = [
    '# Old plan', '', '## Lanes', '', 'Runner: coordinator', '',
    '### Lane 0: Attack this plan',
    'Setup: GPT-5.6 Sol · high · Lane: Codex · Review: none',
    'Worktree: none (read-only)', 'Depends on: none', 'Agents: none', 'Reviewers: none', 'Hygiene: none (read-only critic lane)', '',
    '### Lane 1: Build',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/old/L1', 'Depends on: L0', 'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)', '',
  ].join('\n');
  const parsed = page.app.parsePlanLanes(plan);
  assert.doesNotThrow(() => page.app.loadPlanIntoBoard(parsed, plan));
  const writer = page.app.state.slots.writer.find((s) => s.assigned);
  assert.ok(writer, 'the writer slot is filled');
  assert.equal(writer.assigned.modelId, 'sonnet-5');
  assert.ok(!writer.unresolved);
  const critic = page.app.state.slots.critic.find((s) => s.assigned);
  assert.equal(critic.assigned.modelId, 'gpt-5.6-sol');
  assert.match(textOf(page.slot.renderSlot(critic, 'critic', [], 'L0')), /GPT-5\.6 Sol \(retired\)/);
});

test('the page loads /api/results?days=30 after a good status poll and shows each slot\'s badge for its role', async () => {
  const page = await freshPage({
    fetchImpl: (url) => {
      if (url === '/api/status') return okJson(STATUS);
      if (url === '/api/results?days=30') return okJson(RESULTS);
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.deepEqual(page.calls, ['/api/status', '/api/results?days=30']);
  assert.deepEqual(page.app.state.results, RESULTS);

  const writer = page.app.makeSlot('writer');
  writer.assigned = { modelId: 'gpt-6-luna', title: 'Build', effort: 'high', ownedPaths: '', fallback: null, agents: '',
    reviewer: { modelId: 'opus-5-5', effort: 'high' } };
  const node = page.slot.renderSlot(writer, 'writer', [], 'L1');
  const records = walk(node).filter((n) => n.getAttribute && n.getAttribute('class') === 'lp-slot__record');
  assert.equal(records.length, 2, 'one badge for the writer, one for its reviewer');
  assert.equal(records[0].getAttribute('data-state'), 'data');
  assert.equal(records[0].getAttribute('data-job-type'), 'build');
  assert.equal(textOf(records[0]).replace(/\s+/g, ' ').trim(),
    'Track record: Passed first try 80% · typically 6.1 min · $0.41 per finished job');
  assert.equal(records[1].getAttribute('data-job-type'), 'review');
  assert.match(textOf(records[1]), /Found problems 40%/);

  const researcher = page.app.makeSlot('researcher');
  researcher.assigned = { modelId: 'gpt-6-luna', title: 'Dig', effort: 'low', ownedPaths: '', fallback: null, agents: '' };
  const thin = walk(page.slot.renderSlot(researcher, 'researcher', [], 'L2')).find((n) => n.getAttribute && n.getAttribute('class') === 'lp-slot__record');
  assert.equal(thin.getAttribute('data-state'), 'thin');
  assert.match(textOf(thin), /Not enough data yet \(0\)/);
});

test('when /api/results is unavailable, the page shows no badge and no error', async () => {
  for (const fetchImpl of [
    (url) => (url === '/api/status' ? okJson(STATUS) : { ok: false, status: 404, json: async () => ({ error: 'no route' }) }),
    (url) => { if (url === '/api/status') return okJson(STATUS); throw new Error('connection refused'); },
  ]) {
    const page = await freshPage({ fetchImpl, elements: { 'api-error-banner': 'div' } });
    assert.ok(page.calls.includes('/api/results?days=30'));
    assert.equal(page.app.state.results, null);
    const banner = page.registry.get('api-error-banner');
    assert.equal(banner.textContent, '', 'no error text for a missing results route');
    assert.equal(banner.hasAttribute('hidden'), true, 'the error banner stays hidden');
    const writer = page.app.makeSlot('writer');
    writer.assigned = { modelId: 'gpt-6-luna', title: 'Build', effort: 'high', ownedPaths: '', fallback: null, agents: '',
      reviewer: { modelId: 'opus-5-5', effort: 'high' } };
    const node = page.slot.renderSlot(writer, 'writer', [], 'L1');
    assert.equal(walk(node).filter((n) => n.getAttribute && n.getAttribute('class') === 'lp-slot__record').length, 0);
  }
});

test('a failed status poll clears track records already shown, so no stale badge stays on screen', async () => {
  let statusUp = true;
  const page = await freshPage({
    fetchImpl: (url) => {
      if (url === '/api/status') {
        if (statusUp) return okJson(STATUS);
        throw new Error('collector down');
      }
      if (url === '/api/results?days=30') return okJson(RESULTS);
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.deepEqual(page.app.state.results, RESULTS);
  statusUp = false;
  // pollStatus is not exported; loading a saved layout does not poll, so
  // drive the next poll through the module's own interval callback.
  await page.pollStatus();
  assert.equal(page.app.state.results, null);
  const writer = page.app.makeSlot('writer');
  writer.assigned = { modelId: 'gpt-6-luna', title: 'Build', effort: 'high', ownedPaths: '', fallback: null, agents: '' };
  const node = page.slot.renderSlot(writer, 'writer', [], 'L1');
  assert.equal(walk(node).filter((n) => n.getAttribute && n.getAttribute('class') === 'lp-slot__record').length, 0);
  // The next good poll loads them again straight away.
  statusUp = true;
  await page.pollStatus();
  assert.deepEqual(page.app.state.results, RESULTS);
});

test('a failed status poll never asks for results, so the recorded load-time effects stay the same', async () => {
  const page = await freshPage();
  assert.deepEqual(page.calls, ['/api/status']);
  assert.equal(page.app.state.results, undefined);
});
