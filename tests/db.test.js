import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import {
  openDb,
  upsertEvents,
  upsertTurnMetrics,
  performanceSummary,
  recordSnapshots,
  historySnapshots,
  getCursor,
  saveCursor,
  todayTotals,
  lastUtilizationChangeAt,
  eventCountSince,
} from '../collector/lib/db.js';

test('db.openDb creates and applies schema', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const dbPath = join(tmpDir, 'test.db');
    const db = openDb(dbPath);

    // Check schema was applied by querying tables
    const tables = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`
    ).all();
    const tableNames = tables.map(t => t.name);

    assert.ok(tableNames.includes('usage_events'), 'usage_events table exists');
    assert.ok(tableNames.includes('limit_snapshots'), 'limit_snapshots table exists');
    assert.ok(tableNames.includes('sessions'), 'sessions table exists');
    assert.ok(tableNames.includes('daily_rollups'), 'daily_rollups table exists');
    assert.ok(tableNames.includes('file_cursors'), 'file_cursors table exists');
    assert.ok(tableNames.includes('meta'), 'meta table exists');

    // Check WAL is enabled
    const wal = db.prepare('PRAGMA journal_mode').get();
    assert.strictEqual(wal.journal_mode, 'wal', 'WAL mode enabled');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.upsertEvents dedupes on requestId with last-wins', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Insert event with requestId and output=100
    const count1 = upsertEvents(db, [{
      requestId: 'req-1',
      provider: 'claude',
      sessionId: 'sess-1',
      project: 'test',
      model: 'claude-haiku',
      ts: '2026-07-15T12:00:00Z',
      input: 10,
      output: 100,
      cacheCreation: 0,
      cacheRead: 0,
      cacheCreation1h: 0,
      cacheCreation5m: 0,
      webSearch: 0,
      webFetch: 0,
      reasoningOutput: 0,
      isSubagent: 0
    }]);
    assert.strictEqual(count1, 1, 'first insert returns 1');

    // Re-upsert same requestId with output=500 (streaming scenario)
    const count2 = upsertEvents(db, [{
      requestId: 'req-1',
      provider: 'claude',
      sessionId: 'sess-1',
      project: 'test',
      model: 'claude-haiku',
      ts: '2026-07-15T12:00:00Z',
      input: 10,
      output: 500,  // larger value
      cacheCreation: 0,
      cacheRead: 0,
      cacheCreation1h: 0,
      cacheCreation5m: 0,
      webSearch: 0,
      webFetch: 0,
      reasoningOutput: 0,
      isSubagent: 0
    }]);
    assert.strictEqual(count2, 1, 'second upsert returns 1');

    // Check row count is 1 (deduped)
    const rows = db.prepare('SELECT COUNT(*) as cnt FROM usage_events').get();
    assert.strictEqual(rows.cnt, 1, 'only 1 row in table (deduped)');

    // Check value is the larger one (last-wins)
    const row = db.prepare('SELECT output FROM usage_events WHERE request_id = ?').get('req-1');
    assert.strictEqual(row.output, 500, 'output is larger value (last-wins)');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.turn metrics upsert is idempotent and performance summary keeps catalog rows', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const metrics = [
      {
        provider: 'codex', turnId: 'turn-1', sessionId: 'sess-1', project: 'test',
        model: 'gpt-5.6-sol', effort: 'high', speedMode: 'priority',
        startedAt: new Date(Date.now() - 2000).toISOString(), completedAt: new Date().toISOString(),
        durationMs: 10000, timeToFirstTokenMs: 2000, outputTokens: 80,
        outputTokensPerSec: 10, source: 'test',
      },
      {
        provider: 'claude', turnId: 'msg-1', sessionId: 'sess-2', project: 'test',
        model: 'claude-sonnet-5', effort: 'medium', speedMode: 'standard',
        startedAt: new Date().toISOString(), completedAt: new Date().toISOString(),
        outputTokens: 40, source: 'test',
      },
    ];
    assert.strictEqual(upsertTurnMetrics(db, metrics), 2);
    assert.strictEqual(upsertTurnMetrics(db, [{ ...metrics[0], durationMs: null, outputTokens: 100 }]), 1);

    const codex = performanceSummary(db, { provider: 'codex', days: 30 }).providers.codex;
    assert.deepStrictEqual(codex.models.map((m) => m.label), [
      'GPT-6 Luna', 'GPT-6.1 Sol', 'GPT-6 Astra',
      'GPT-5.6 Sol', 'GPT-5.6 Terra', 'GPT-5.6 Luna', 'GPT-5.5',
      'GPT-5.4 Mini', 'GPT-5.3 Codex Spark', 'Internal auto review',
    ]);
    const sol = codex.models.find((m) => m.model === 'gpt-5.6-sol');
    assert.strictEqual(sol.turns, 1);
    assert.strictEqual(sol.outputTokens, 100);
    assert.strictEqual(sol.avgDurationMs, 10000, 'null update does not erase duration');
    assert.strictEqual(sol.avgTimeToFirstTokenMs, 2000);
    assert.strictEqual(sol.avgOutputTokensPerSec, 10);
    assert.deepStrictEqual(sol.effortCounts, { high: 1 });
    assert.strictEqual(codex.latest.label, 'GPT-5.6 Sol');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.recordSnapshots skips identical consecutive snapshots', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const windows = [
      { key: 'five_hour', utilization: 63.5, resetsAt: '2026-07-15T23:00:00Z' }
    ];

    // First snapshot
    const count1 = recordSnapshots(db, 'claude', windows, '2026-07-15T12:00:00Z');
    assert.strictEqual(count1, 1, 'first snapshot inserted');

    // Identical snapshot (same util and resets_at)
    const count2 = recordSnapshots(db, 'claude', windows, '2026-07-15T12:01:00Z');
    assert.strictEqual(count2, 0, 'identical snapshot skipped');

    // Changed window (different util)
    const windows2 = [
      { key: 'five_hour', utilization: 65.0, resetsAt: '2026-07-15T23:00:00Z' }
    ];
    const count3 = recordSnapshots(db, 'claude', windows2, '2026-07-15T12:02:00Z');
    assert.strictEqual(count3, 1, 'changed snapshot inserted');

    // Check total snapshots: should be 2 (first + changed, not the duplicate)
    const rows = db.prepare('SELECT COUNT(*) as cnt FROM limit_snapshots').get();
    assert.strictEqual(rows.cnt, 2, 'total 2 snapshots (skipped duplicate)');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.historySnapshots hides fabricated weekly series without deleting raw rows', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const now = Date.now();
    const at = (minutesAgo) => new Date(now - minutesAgo * 60000).toISOString();

    recordSnapshots(db, 'antigravity', [
      { key: 'gemini_weekly_bucket', utilization: 7, resetsAt: at(-10080) },
      { key: 'claude_gpt_weekly_bucket', utilization: 0, resetsAt: at(-10080) },
      { key: 'bucket_1', utilization: 0, resetsAt: at(-300) },
      { key: 'gemini_bucket', utilization: 19, resetsAt: at(-300) },
    ], at(20));
    recordSnapshots(db, 'claude', [
      { key: 'seven_day_fable', utilization: 0, resetsAt: at(-10080) },
      { key: 'seven_day', utilization: 68, resetsAt: at(-10080) },
    ], at(15));
    recordSnapshots(db, 'claude', [
      { key: 'seven_day_fable', utilization: 100, resetsAt: at(-10080) },
    ], at(10));
    recordSnapshots(db, 'claude', [
      { key: 'seven_day_fable', utilization: 0, resetsAt: at(-20160) },
    ], at(5));

    const visible = historySnapshots(db, { days: 1 });
    assert.deepStrictEqual(
      visible.map((row) => [row.provider, row.window_key, row.utilization]),
      [
        ['antigravity', 'bucket_1', 0],
        ['antigravity', 'gemini_bucket', 19],
        ['claude', 'seven_day', 68],
        ['claude', 'seven_day_fable', 100],
        ['claude', 'seven_day_fable', 0],
      ],
      'keeps real limits and begins Fable history at the first provider-supplied usage'
    );
    assert.strictEqual(
      db.prepare('SELECT COUNT(*) AS count FROM limit_snapshots').get().count,
      8,
      'raw audit rows are preserved'
    );

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.historySnapshots removes only the known transient mixed Antigravity bucket', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    recordSnapshots(db, 'antigravity', [
      { key: 'bucket_1', utilization: 0, resetsAt: null },
    ], '2026-08-21T17:43:49.962Z');
    recordSnapshots(db, 'antigravity', [
      { key: 'bucket_1', utilization: 25, resetsAt: null },
    ], '2026-08-22T17:43:49.962Z');

    assert.deepStrictEqual(
      historySnapshots(db, { days: 36500, provider: 'antigravity' }).map((row) => row.utilization),
      [25],
      'a later source-backed generic pool remains visible'
    );

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.historySnapshots keeps valid Fable zeroes after the trust boundary leaves the chart range', () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const now = Date.now();
    const at = (daysAgo) => new Date(now - daysAgo * 86400000).toISOString();

    recordSnapshots(db, 'claude', [
      { key: 'seven_day_fable', utilization: 0, resetsAt: at(-7) },
    ], at(3));
    recordSnapshots(db, 'claude', [
      { key: 'seven_day_fable', utilization: 100, resetsAt: at(-7) },
    ], at(2));
    recordSnapshots(db, 'claude', [
      { key: 'seven_day_fable', utilization: 0, resetsAt: at(-14) },
      { key: 'seven_day_fable_5', utilization: 0, resetsAt: at(-14) },
    ], at(0.1));

    assert.deepStrictEqual(
      historySnapshots(db, { days: 1, provider: 'claude' }).map((row) => [row.window_key, row.utilization]),
      [['seven_day_fable', 0]],
      'each all-time trust boundary keeps its own real reset and hides an untrusted sibling series'
    );

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.getCursor and saveCursor round-trip including lineCount', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const path = '/test/file.jsonl';
    const cursor = {
      inode: 12345,
      bytesRead: 1024,
      mtime: '2026-07-15T12:00:00Z',
      lineCount: 42
    };

    // Save cursor
    saveCursor(db, path, cursor);

    // Load cursor
    const loaded = getCursor(db, path);
    assert.deepStrictEqual(loaded, cursor, 'cursor round-trips exactly');

    // Update and verify
    const cursor2 = {
      inode: 12345,
      bytesRead: 2048,
      mtime: '2026-07-15T12:01:00Z',
      lineCount: 100
    };
    saveCursor(db, path, cursor2);
    const loaded2 = getCursor(db, path);
    assert.deepStrictEqual(loaded2, cursor2, 'updated cursor round-trips');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.todayTotals shape and aggregation', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Insert some events for today
    const day = '2026-07-15';
    const ts = '2026-07-15T12:00:00Z';

    upsertEvents(db, [
      {
        requestId: 'req-1', provider: 'claude', sessionId: 'sess-1', project: 'proj-1',
        model: 'claude-haiku', ts,
        input: 100, output: 200, cacheCreation: 50, cacheRead: 30,
        cacheCreation1h: 50, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
        reasoningOutput: 0, isSubagent: 0
      },
      {
        requestId: 'req-2', provider: 'claude', sessionId: 'sess-1', project: 'proj-1',
        model: 'claude-haiku', ts,
        input: 50, output: 100, cacheCreation: 25, cacheRead: 15,
        cacheCreation1h: 25, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
        reasoningOutput: 0, isSubagent: 0
      }
    ]);

    // Need to manually insert daily_rollups since applyEvents requires config
    db.prepare(`
      INSERT INTO daily_rollups (day, provider, model, project, input, output, cache_read, cache_creation, weighted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(day, 'claude', 'claude-haiku', 'proj-1', 150, 300, 45, 75, 100);

    const totals = todayTotals(db, 'claude', day);

    assert.strictEqual(totals.input, 150, 'totals.input aggregates');
    assert.strictEqual(totals.output, 300, 'totals.output aggregates');
    assert.strictEqual(totals.cacheRead, 45, 'totals.cacheRead aggregates');
    assert.strictEqual(totals.cacheCreation, 75, 'totals.cacheCreation aggregates');
    assert.ok(totals.byModel['claude-haiku'], 'byModel has entry for model');
    assert.strictEqual(totals.byModel['claude-haiku'].input, 150, 'byModel.input correct');
    assert.strictEqual(totals.byModel['claude-haiku'].output, 300, 'byModel.output correct');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.lastUtilizationChangeAt returns newest differing captured_at', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Record snapshots with changing utilization
    const time1 = '2026-07-15T10:00:00Z';
    const time2 = '2026-07-15T11:00:00Z';
    const time3 = '2026-07-15T12:00:00Z';

    recordSnapshots(db, 'claude', [{ key: 'five_hour', utilization: 60.0, resetsAt: null }], time1);
    recordSnapshots(db, 'claude', [{ key: 'five_hour', utilization: 65.0, resetsAt: null }], time2);
    recordSnapshots(db, 'claude', [{ key: 'five_hour', utilization: 70.0, resetsAt: null }], time3);

    const changeTime = lastUtilizationChangeAt(db, 'claude', 'five_hour');

    // The newest row (70.0 at time3) differs from the previous (65.0), so the change
    // is at time2 (the first differing row when walking backward)
    assert.strictEqual(changeTime, time2, 'returns time of last change (65% at time2)');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.lastUtilizationChangeAt returns earliest time when all identical (frozen)', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Record identical utilization over time (frozen)
    const time1 = '2026-07-15T10:00:00Z';
    const time2 = '2026-07-15T11:00:00Z';
    const time3 = '2026-07-15T12:00:00Z';

    recordSnapshots(db, 'claude', [{ key: 'five_hour', utilization: 75.0, resetsAt: null }], time1);
    recordSnapshots(db, 'claude', [{ key: 'five_hour', utilization: 75.0, resetsAt: null }], time2);
    recordSnapshots(db, 'claude', [{ key: 'five_hour', utilization: 75.0, resetsAt: null }], time3);

    const changeTime = lastUtilizationChangeAt(db, 'claude', 'five_hour');

    // All rows identical; return earliest sighting
    assert.strictEqual(changeTime, time1, 'returns earliest time when all identical');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.lastUtilizationChangeAt returns null when no rows exist', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const changeTime = lastUtilizationChangeAt(db, 'claude', 'five_hour');

    assert.strictEqual(changeTime, null, 'null for non-existent window');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db.eventCountSince counts usage_events ts >= sinceIso', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'db-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const baseTime = Date.now();
    const ts1 = new Date(baseTime - 7200000).toISOString(); // 2 hours ago
    const ts2 = new Date(baseTime - 3600000).toISOString(); // 1 hour ago
    const ts3 = new Date(baseTime - 1800000).toISOString(); // 30 min ago

    upsertEvents(db, [
      {
        requestId: 'req-1', provider: 'claude', sessionId: 'sess-1', project: 'test',
        model: 'claude-haiku', ts: ts1,
        input: 10, output: 20, cacheCreation: 0, cacheRead: 0,
        cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
        reasoningOutput: 0, isSubagent: 0
      },
      {
        requestId: 'req-2', provider: 'claude', sessionId: 'sess-1', project: 'test',
        model: 'claude-haiku', ts: ts2,
        input: 30, output: 40, cacheCreation: 0, cacheRead: 0,
        cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
        reasoningOutput: 0, isSubagent: 0
      },
      {
        requestId: 'req-3', provider: 'claude', sessionId: 'sess-1', project: 'test',
        model: 'claude-haiku', ts: ts3,
        input: 50, output: 60, cacheCreation: 0, cacheRead: 0,
        cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
        reasoningOutput: 0, isSubagent: 0
      }
    ]);

    // Count events since ts2 (1 hour ago): should include ts2 and ts3
    const count = eventCountSince(db, 'claude', ts2);
    assert.strictEqual(count, 2, 'counts events at and after ts2');

    // Count events since a time between ts2 and ts3: should include only ts3
    const midTime = new Date(baseTime - 2400000).toISOString(); // 40 min ago
    const count2 = eventCountSince(db, 'claude', midTime);
    assert.strictEqual(count2, 1, 'counts only ts3 after midTime');

    // Count since way in the future: should be 0
    const futureTime = new Date(baseTime + 3600000).toISOString();
    const count3 = eventCountSince(db, 'claude', futureTime);
    assert.strictEqual(count3, 0, 'counts 0 events in the future');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
