// @ts-check
/**
 * Focused tests for providers.<name>.weeklyModels (see docs/STATUS-CONTRACT.md
 * and collector/lib/status-writer.js's computeWeeklyModels /
 * collector/lib/db.js's weeklyModelTotals).
 */
import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb, recordAntigravityQuotaSample, antigravityWeeklyByModel } from '../collector/lib/db.js';
import { buildStatus } from '../collector/lib/status-writer.js';

function insertRollup(db, { day, provider, model, input, output }) {
  db.prepare(
    `INSERT INTO daily_rollups (day, provider, model, project, input, output, cache_read, cache_creation, weighted)
       VALUES (?, ?, ?, 'test-project', ?, ?, 0, 0, 0)`
  ).run(day, provider, model, input, output);
}

function daysAgoStr(n) {
  const d = new Date(Date.now() - n * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const config = {
  port: 8990,
  alertThresholds: [80, 95],
  providers: {
    claude: { enabled: true },
    codex: { enabled: true },
    antigravity: { enabled: true },
  },
  menubar: { providerLabels: { claude: 'C', codex: 'X', antigravity: 'A' } },
};

function baseState(overrides) {
  return {
    ok: true,
    stale: false,
    lastSuccessAt: new Date().toISOString(),
    error: null,
    parseErrors: 0,
    source: 'test',
    windows: [],
    meta: {},
    ...overrides,
  };
}

test('weeklyModels: codex lists every standard model independently, with unknown ids separate', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'weekly-models-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    insertRollup(db, { day: daysAgoStr(1), provider: 'codex', model: 'gpt-5.6-sol', input: 1000, output: 2000 });
    insertRollup(db, { day: daysAgoStr(2), provider: 'codex', model: 'gpt-5.6-terra', input: 100, output: 100 });
    insertRollup(db, { day: daysAgoStr(3), provider: 'codex', model: 'codex-auto-review', input: 50, output: 50 });
    insertRollup(db, { day: daysAgoStr(3), provider: 'codex', model: 'unknown', input: 25, output: 25 });

    const providerStates = {
      codex: baseState({ windows: [{ key: 'secondary', label: 'Weekly', utilization: 10, resetsAt: null }] }),
    };
    const status = buildStatus({ config, providerStates, db });
    const wm = status.providers.codex.weeklyModels;

    assert.deepStrictEqual(
      wm.map((m) => m.model),
      ['GPT-6 Luna', 'GPT-6.1 Sol', 'GPT-6 Astra', 'GPT-5.6 Sol', 'GPT-5.6 Terra', 'GPT-5.6 Luna', 'GPT-5.5', 'GPT-5.4 Mini', 'GPT-5.3 Codex Spark', 'Internal auto review', 'Unknown model']
    );
    assert.strictEqual(wm.find((m) => m.model === 'GPT-5.6 Sol').tokens, 3000);
    assert.strictEqual(wm.find((m) => m.model === 'GPT-5.6 Terra').tokens, 200);
    assert.strictEqual(wm.find((m) => m.model === 'GPT-5.6 Luna').tokens, 0);
    assert.strictEqual(wm.find((m) => m.model === 'GPT-5.5').tokens, 0);
    assert.strictEqual(wm.find((m) => m.model === 'GPT-5.4 Mini').tokens, 0);
    assert.strictEqual(wm.find((m) => m.model === 'GPT-5.3 Codex Spark').tokens, 0);
    assert.strictEqual(wm.find((m) => m.model === 'Internal auto review').tokens, 100);
    assert.strictEqual(wm.find((m) => m.model === 'Unknown model').tokens, 50);
    assert.ok(!wm.some((m) => m.model === 'Other'), 'known and unknown models are never folded into Other');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('weeklyModels: codex keeps every catalog row when only one model has usage', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'weekly-models-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    insertRollup(db, { day: daysAgoStr(1), provider: 'codex', model: 'gpt-5.6-sol', input: 10, output: 10 });

    const providerStates = {
      codex: baseState({ windows: [{ key: 'secondary', label: 'Weekly', utilization: 10, resetsAt: null }] }),
    };
    const status = buildStatus({ config, providerStates, db });
    const wm = status.providers.codex.weeklyModels;

    assert.ok(!wm.some((m) => m.model === 'Other'));
    assert.strictEqual(wm.length, 10);
    assert.deepStrictEqual(wm.map((m) => m.model), [
      'GPT-6 Luna', 'GPT-6.1 Sol', 'GPT-6 Astra',
      'GPT-5.6 Sol', 'GPT-5.6 Terra', 'GPT-5.6 Luna', 'GPT-5.5',
      'GPT-5.4 Mini', 'GPT-5.3 Codex Spark', 'Internal auto review'
    ]);

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('weeklyModels: claude lists friendly names for models with rows, sorted desc', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'weekly-models-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    insertRollup(db, { day: daysAgoStr(1), provider: 'claude', model: 'claude-opus-4-8', input: 500, output: 500 });
    insertRollup(db, { day: daysAgoStr(2), provider: 'claude', model: 'claude-sonnet-5', input: 3000, output: 4000 });
    insertRollup(db, { day: daysAgoStr(2), provider: 'claude', model: 'claude-haiku-4-5-20251001', input: 10, output: 10 });

    const providerStates = {
      claude: baseState({ windows: [{ key: 'seven_day', label: 'Weekly', utilization: 10, resetsAt: null }] }),
    };
    const status = buildStatus({ config, providerStates, db });
    const wm = status.providers.claude.weeklyModels;

    assert.deepStrictEqual(
      wm.map((m) => m.model),
      ['Sonnet 5', 'Opus 4.8', 'Haiku 4.5']
    );
    assert.strictEqual(wm.find((m) => m.model === 'Sonnet 5').tokens, 7000);
    assert.strictEqual(wm.find((m) => m.model === 'Opus 4.8').tokens, 1000);
    assert.strictEqual(wm.find((m) => m.model === 'Haiku 4.5').tokens, 20);

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('weeklyModels: excludes rows older than the weekly window and respects an explicit resetsAt', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'weekly-models-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    // Inside the window (< 7 days before "now"/resetsAt).
    insertRollup(db, { day: daysAgoStr(2), provider: 'claude', model: 'claude-sonnet-5', input: 100, output: 100 });
    // Outside the window (well over a week old).
    insertRollup(db, { day: daysAgoStr(20), provider: 'claude', model: 'claude-opus-4-8', input: 9999, output: 9999 });

    const resetsAt = new Date(Date.now() + 3600000).toISOString();
    const providerStates = {
      claude: baseState({ windows: [{ key: 'seven_day', label: 'Weekly', utilization: 10, resetsAt }] }),
    };
    const status = buildStatus({ config, providerStates, db });
    const wm = status.providers.claude.weeklyModels;

    assert.deepStrictEqual(wm, [{ model: 'Sonnet 5', tokens: 200 }]);

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('weeklyModels: antigravity with nothing sampled yet is []', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'weekly-models-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const providerStates = { antigravity: baseState({ windows: [] }) };
    const status = buildStatus({ config, providerStates, db });
    assert.deepStrictEqual(status.providers.antigravity.weeklyModels, []);
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('weeklyModels: [] when db is not provided (shape test path)', () => {
  const providerStates = { claude: baseState({ windows: [] }) };
  const status = buildStatus({ config, providerStates });
  assert.deepStrictEqual(status.providers.claude.weeklyModels, []);
});

// ============================================================================
// Antigravity: sampled weekly share per model
// ============================================================================

const WEEK = '2026-09-10T21:21:19Z';
const OTHER_WEEK = '2026-09-05T02:00:10Z';

/** The weekly windows the collector publishes, which scope the attribution rows. */
function antigravityWeeklyWindows() {
  return [
    { key: 'gemini_bucket', label: 'Gemini models — 5-hour limit', utilization: 100, resetsAt: '2026-09-04T02:21:19Z' },
    { key: 'gemini_weekly_bucket', label: 'Gemini models — weekly limit', utilization: 17, resetsAt: WEEK },
    { key: 'claude_gpt_weekly_bucket', label: 'Claude & GPT models — weekly limit', utilization: 45, resetsAt: OTHER_WEEK },
  ];
}

function sample(db, { pool, week, remaining, model, modelPool, at }) {
  return recordAntigravityQuotaSample(db, {
    pool,
    weekReset: week,
    remaining,
    selectedModel: model ?? null,
    selectedModelPool: modelPool ?? null,
    observedAt: at || new Date().toISOString(),
  });
}

test('antigravity quota: the first reading only sets a baseline, it credits nothing', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-quota-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const first = sample(db, { pool: 'gemini', week: WEEK, remaining: 0.9, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    assert.strictEqual(first, null);
    assert.deepStrictEqual(antigravityWeeklyByModel(db, [WEEK]), []);
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('antigravity quota: a drop is credited to the selected model of that pool', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-quota-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    sample(db, { pool: 'gemini', week: WEEK, remaining: 0.9, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    const moved = sample(db, { pool: 'gemini', week: WEEK, remaining: 0.86, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    assert.strictEqual(moved.model, 'Gemini 3.8 Flash (High)');
    assert.ok(Math.abs(moved.credited - 0.04) < 1e-9);

    const rows = antigravityWeeklyByModel(db, [WEEK]);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].model, 'Gemini 3.8 Flash (High)');
    assert.ok(Math.abs(rows[0].percent - 4) < 1e-6);
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("antigravity quota: a drop is never credited to a model from another pool", () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-quota-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    // The Claude/GPT pool moved while a Gemini model was selected — something else
    // spent it, so crediting the selected model would be an invented number.
    sample(db, { pool: 'claude_gpt', week: OTHER_WEEK, remaining: 0.6, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    const moved = sample(db, { pool: 'claude_gpt', week: OTHER_WEEK, remaining: 0.5, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    assert.strictEqual(moved.model, '');

    const rows = antigravityWeeklyByModel(db, [OTHER_WEEK]);
    assert.deepStrictEqual(rows.map((r) => r.model), ['']);
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('antigravity quota: a refill and provider rounding are not usage', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-quota-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    sample(db, { pool: 'gemini', week: WEEK, remaining: 0.5, model: 'Gemini 3.1 Pro (High)', modelPool: 'gemini' });
    assert.strictEqual(sample(db, { pool: 'gemini', week: WEEK, remaining: 0.7, model: 'Gemini 3.1 Pro (High)', modelPool: 'gemini' }), null);
    assert.strictEqual(sample(db, { pool: 'gemini', week: WEEK, remaining: 0.69995, model: 'Gemini 3.1 Pro (High)', modelPool: 'gemini' }), null);
    assert.deepStrictEqual(antigravityWeeklyByModel(db, [WEEK]), []);
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('antigravity quota: a new week starts clean instead of counting the refill', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-quota-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    sample(db, { pool: 'gemini', week: WEEK, remaining: 0.2, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    sample(db, { pool: 'gemini', week: WEEK, remaining: 0.1, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    // Week rolls over: the reading jumps back to full, and the old week's rows stay put.
    const rollover = sample(db, { pool: 'gemini', week: '2026-09-17T21:21:19Z', remaining: 1, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    assert.strictEqual(rollover, null);
    assert.deepStrictEqual(antigravityWeeklyByModel(db, ['2026-09-17T21:21:19Z']), []);
    assert.strictEqual(antigravityWeeklyByModel(db, [WEEK]).length, 1);
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('weeklyModels: antigravity reports a sampled weeklyPercent, pooling what it could not place', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'weekly-models-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    sample(db, { pool: 'gemini', week: WEEK, remaining: 1, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    sample(db, { pool: 'gemini', week: WEEK, remaining: 0.9, model: 'Gemini 3.8 Flash (High)', modelPool: 'gemini' });
    sample(db, { pool: 'gemini', week: WEEK, remaining: 0.88, model: null, modelPool: null });
    sample(db, { pool: 'claude_gpt', week: OTHER_WEEK, remaining: 1, model: null, modelPool: null });
    sample(db, { pool: 'claude_gpt', week: OTHER_WEEK, remaining: 0.97, model: 'Claude Opus 4.6 (Thinking)', modelPool: 'claude_gpt' });

    const providerStates = { antigravity: baseState({ windows: antigravityWeeklyWindows() }) };
    const status = buildStatus({ config, providerStates, db });
    assert.deepStrictEqual(status.providers.antigravity.weeklyModels, [
      { model: 'Gemini 3.8 Flash (High)', weeklyPercent: 10 },
      { model: 'Not attributed', weeklyPercent: 2 },
      { model: 'Claude Opus 4.6 (Thinking)', weeklyPercent: 3 },
    ].sort((a, b) => b.weeklyPercent - a.weeklyPercent || a.model.localeCompare(b.model)));
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('weeklyModels: antigravity ignores rows from a week that has already ended', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'weekly-models-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    sample(db, { pool: 'gemini', week: '2026-09-03T21:21:19Z', remaining: 1, model: 'Gemini 3.1 Pro (High)', modelPool: 'gemini' });
    sample(db, { pool: 'gemini', week: '2026-09-03T21:21:19Z', remaining: 0.5, model: 'Gemini 3.1 Pro (High)', modelPool: 'gemini' });

    const providerStates = { antigravity: baseState({ windows: antigravityWeeklyWindows() }) };
    const status = buildStatus({ config, providerStates, db });
    assert.deepStrictEqual(status.providers.antigravity.weeklyModels, []);
    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
