import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb, upsertEvents, historyHourly, getMeta } from '../collector/lib/db.js';
import { applyEvents, rebuildAll, backfillHourlyRollups } from '../collector/lib/rollups.js';

const testConfig = {
  modelWeights: {
    claude: { fable: 5.0, haiku: 0.25, default: 1.0 },
    codex: { default: 1.0 }
  }
};

/** Minimal UsageEvent factory with the fields db/rollups read. */
function ev(overrides) {
  return {
    requestId: 'r',
    provider: 'claude',
    sessionId: 'sess-1',
    project: 'proj',
    model: 'claude-sonnet',
    ts: '2026-07-15T12:00:00Z',
    input: 0,
    output: 0,
    cacheCreation: 0,
    cacheRead: 0,
    cacheCreation1h: 0,
    cacheCreation5m: 0,
    webSearch: 0,
    webFetch: 0,
    reasoningOutput: 0,
    isSubagent: 0,
    ...overrides
  };
}

test('hourly_rollups: applyEvents buckets by LOCAL hour and day (not UTC)', (t) => {
  // Pin the time zone for this test so it proves LOCAL bucketing on any machine,
  // including a UTC-only cloud container (2026-11-03 review). Node applies a
  // change to process.env.TZ immediately; each test file runs in its own process.
  const savedTz = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'hourly-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // 13:30 UTC on the US spring-forward day is 06:30 PDT (UTC-7) in Los Angeles.
    // A UTC bucket would be hour 13, so hour 6 proves the bucket is LOCAL.
    const ts = '2026-03-08T13:30:00Z';
    const expectedHour = 6;
    const expectedDay = '2026-03-08';
    assert.strictEqual(new Date(ts).getHours(), expectedHour,
      'precondition: the pinned time zone is in effect');

    const e = ev({ requestId: 'r1', ts, model: 'claude-sonnet', input: 10, output: 20 });
    upsertEvents(db, [e]);
    applyEvents(db, [e], testConfig);

    const rows = db.prepare(
      `SELECT day, hour, tokens, weighted FROM hourly_rollups WHERE provider = 'claude'`
    ).all();
    assert.strictEqual(rows.length, 1, 'one hourly bucket created');
    assert.strictEqual(rows[0].hour, expectedHour, 'hour is the LOCAL hour');
    assert.strictEqual(rows[0].day, expectedDay, 'day is the LOCAL calendar day');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  }
});

test('hourly_rollups: tokens = raw four-column sum, weighted matches daily formula', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'hourly-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const ts = '2026-07-15T12:00:00Z';

    // fable (weight 5.0): input 100, output 100, cacheCreation 50, cacheRead 30
    const e = ev({
      requestId: 'r-fable', model: 'claude-fable-5', ts,
      input: 100, output: 100, cacheCreation: 50, cacheRead: 30
    });
    upsertEvents(db, [e]);
    applyEvents(db, [e], testConfig);

    const hour = new Date(ts).getHours();
    const row = db.prepare(
      `SELECT tokens, weighted FROM hourly_rollups WHERE provider='claude' AND hour=?`
    ).get(hour);

    // tokens = input + output + cache_creation + cache_read = 100+100+50+30 = 280
    assert.strictEqual(row.tokens, 280, 'tokens is raw four-column total');
    // weighted = (input + output*4 + cacheCreation) * 5 = (100+400+50)*5 = 2750
    assert.strictEqual(row.weighted, 2750, 'weighted uses daily_rollups model formula');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hourly_rollups: weighted sums multiple models within one hour', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'hourly-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const ts = '2026-07-15T12:00:00Z';
    const hour = new Date(ts).getHours();

    const fable = ev({ requestId: 'r-f', model: 'claude-fable-5', ts, input: 100, output: 100, cacheCreation: 50 });
    const haiku = ev({ requestId: 'r-h', model: 'claude-haiku-3', ts, input: 100, output: 100, cacheCreation: 50 });
    upsertEvents(db, [fable, haiku]);
    applyEvents(db, [fable, haiku], testConfig);

    const row = db.prepare(
      `SELECT tokens, weighted FROM hourly_rollups WHERE provider='claude' AND hour=?`
    ).get(hour);

    // fable weighted = 550*5 = 2750 ; haiku weighted = round(550*0.25) = 138 ; sum = 2888
    assert.strictEqual(row.weighted, 2888, 'weighted = per-model round then sum');
    // tokens = (100+100+50)*2 = 500 (cacheRead 0)
    assert.strictEqual(row.tokens, 500, 'tokens sums across models');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hourly_rollups: no double-count after streaming re-upsert', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'hourly-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const ts = '2026-07-15T12:00:00Z';
    const hour = new Date(ts).getHours();

    const e1 = ev({ requestId: 'r-stream', model: 'claude-sonnet', ts, input: 10, output: 100 });
    upsertEvents(db, [e1]);
    applyEvents(db, [e1], testConfig);
    // stream rewrites the SAME requestId with a larger output
    const e2 = { ...e1, output: 500 };
    upsertEvents(db, [e2]);
    applyEvents(db, [e2], testConfig);

    const row = db.prepare(
      `SELECT weighted FROM hourly_rollups WHERE provider='claude' AND hour=?`
    ).get(hour);
    // weighted = (10 + 500*4) * 1.0 = 2010, NOT 10+100*4 + 10+500*4
    assert.strictEqual(row.weighted, 2010, 'reflects last-wins value, no double count');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hourly_rollups: rebuildAll reproduces incremental result exactly', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'hourly-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const events = [
      ev({ requestId: 'a', model: 'claude-fable-5', ts: '2026-07-15T12:00:00Z', input: 10, output: 20, cacheCreation: 5 }),
      ev({ requestId: 'b', model: 'claude-haiku-3', ts: '2026-07-15T18:00:00Z', input: 30, output: 40 }),
      ev({ requestId: 'c', provider: 'codex', model: 'gpt-5.6-sol', ts: '2026-07-14T09:00:00Z', input: 5, output: 5 })
    ];
    upsertEvents(db, events);
    applyEvents(db, events, testConfig);

    const incremental = db.prepare(
      `SELECT day, hour, provider, tokens, weighted FROM hourly_rollups ORDER BY provider, day, hour`
    ).all();

    db.exec('DELETE FROM hourly_rollups');
    rebuildAll(db, testConfig);

    const rebuilt = db.prepare(
      `SELECT day, hour, provider, tokens, weighted FROM hourly_rollups ORDER BY provider, day, hour`
    ).all();

    assert.deepStrictEqual(rebuilt, incremental, 'rebuildAll hourly == incremental hourly');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('backfillHourlyRollups: runs once, then guarded no-op forever', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'hourly-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Insert raw events only (no applyEvents), so hourly_rollups starts empty.
    const e1 = ev({ requestId: 'r1', model: 'claude-fable-5', ts: '2026-07-15T12:00:00Z', input: 100, output: 100 });
    upsertEvents(db, [e1]);
    assert.strictEqual(
      db.prepare('SELECT COUNT(*) n FROM hourly_rollups').get().n, 0,
      'hourly_rollups empty before backfill'
    );

    // First run backfills and sets the guard.
    const first = backfillHourlyRollups(db, testConfig);
    assert.strictEqual(first.backfilled, true, 'first call backfills');
    assert.ok(first.days >= 1, 'reports days processed');
    const after1 = db.prepare('SELECT COUNT(*) n FROM hourly_rollups').get().n;
    assert.strictEqual(after1, 1, 'one hourly row created from history');
    assert.ok(getMeta(db, 'hourly_backfill_v1'), 'guard meta key set');

    // Add MORE history, then call again: guard makes it a no-op (rows unchanged).
    const e2 = ev({ requestId: 'r2', model: 'claude-haiku-3', ts: '2026-07-16T03:00:00Z', input: 50, output: 50 });
    upsertEvents(db, [e2]);
    const second = backfillHourlyRollups(db, testConfig);
    assert.strictEqual(second.backfilled, false, 'second call is a guarded no-op');
    assert.strictEqual(second.days, 0, 'no work reported on re-run');
    const after2 = db.prepare('SELECT COUNT(*) n FROM hourly_rollups').get().n;
    assert.strictEqual(after2, 1, 'no new backfill despite new events (guard holds)');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
