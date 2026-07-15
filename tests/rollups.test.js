import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb, upsertEvents } from '../collector/lib/db.js';
import { applyEvents, rebuildAll } from '../collector/lib/rollups.js';

const testConfig = {
  modelWeights: {
    claude: {
      fable: 5.0,
      haiku: 0.25,
      default: 1.0
    },
    codex: {
      default: 1.0
    }
  }
};

test('rollups.applyEvents no double-count after streaming replace', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'rollup-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const day = '2026-07-15';
    const ts = '2026-07-15T12:00:00Z';

    // Insert event with output=100
    const event1 = {
      requestId: 'req-stream-1',
      provider: 'claude',
      sessionId: 'sess-1',
      project: 'test',
      model: 'claude-haiku',
      ts,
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
    };

    upsertEvents(db, [event1]);
    applyEvents(db, [event1], testConfig);

    // Get rollup after first insert
    const rollup1 = db.prepare(
      `SELECT output FROM daily_rollups WHERE day = ? AND provider = ? AND model = ?`
    ).get(day, 'claude', 'claude-haiku');
    assert.strictEqual(rollup1.output, 100, 'initial rollup shows output=100');

    // Re-upsert same requestId with output=500 (streaming scenario)
    const event2 = { ...event1, output: 500 };
    upsertEvents(db, [event2]);
    applyEvents(db, [event2], testConfig);

    // Get rollup after re-insert
    const rollup2 = db.prepare(
      `SELECT output FROM daily_rollups WHERE day = ? AND provider = ? AND model = ?`
    ).get(day, 'claude', 'claude-haiku');
    assert.strictEqual(rollup2.output, 500, 'rollup shows 500, not 600 (no double-count)');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollups.applyEvents weighted math with model multipliers', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'rollup-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const day = '2026-07-15';
    const ts = '2026-07-15T12:00:00Z';

    // fable event: weight=5.0, formula = (input + output*4 + cache_creation) * 5.0
    const fableEvent = {
      requestId: 'req-fable',
      provider: 'claude',
      sessionId: 'sess-1',
      project: 'proj',
      model: 'claude-fable-5',
      ts,
      input: 100,
      output: 100,
      cacheCreation: 50,
      cacheRead: 0,
      cacheCreation1h: 0,
      cacheCreation5m: 0,
      webSearch: 0,
      webFetch: 0,
      reasoningOutput: 0,
      isSubagent: 0
    };

    // haiku event: weight=0.25
    const haikuEvent = {
      requestId: 'req-haiku',
      provider: 'claude',
      sessionId: 'sess-2',
      project: 'proj',
      model: 'claude-haiku-3',
      ts,
      input: 100,
      output: 100,
      cacheCreation: 50,
      cacheRead: 0,
      cacheCreation1h: 0,
      cacheCreation5m: 0,
      webSearch: 0,
      webFetch: 0,
      reasoningOutput: 0,
      isSubagent: 0
    };

    upsertEvents(db, [fableEvent, haikuEvent]);
    applyEvents(db, [fableEvent, haikuEvent], testConfig);

    // fable: (100 + 100*4 + 50) * 5.0 = 550 * 5 = 2750
    const fableRollup = db.prepare(
      `SELECT weighted FROM daily_rollups WHERE model = 'claude-fable-5'`
    ).get();
    assert.strictEqual(fableRollup.weighted, 2750, 'fable weighted = 2750');

    // haiku: (100 + 100*4 + 50) * 0.25 = 550 * 0.25 = 137.5 -> rounded to 138
    const haikuRollup = db.prepare(
      `SELECT weighted FROM daily_rollups WHERE model = 'claude-haiku-3'`
    ).get();
    assert.strictEqual(haikuRollup.weighted, 138, 'haiku weighted = 138 (rounded)');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollups.rebuildAll equals incremental result', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'rollup-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const day = '2026-07-15';
    const ts = '2026-07-15T12:00:00Z';

    const events = [
      {
        requestId: 'req-1',
        provider: 'claude',
        sessionId: 'sess-1',
        project: 'proj-1',
        model: 'claude-haiku',
        ts,
        input: 100,
        output: 200,
        cacheCreation: 50,
        cacheRead: 0,
        cacheCreation1h: 0,
        cacheCreation5m: 0,
        webSearch: 0,
        webFetch: 0,
        reasoningOutput: 0,
        isSubagent: 0
      },
      {
        requestId: 'req-2',
        provider: 'claude',
        sessionId: 'sess-1',
        project: 'proj-1',
        model: 'claude-sonnet',
        ts,
        input: 50,
        output: 100,
        cacheCreation: 25,
        cacheRead: 0,
        cacheCreation1h: 0,
        cacheCreation5m: 0,
        webSearch: 0,
        webFetch: 0,
        reasoningOutput: 0,
        isSubagent: 0
      }
    ];

    upsertEvents(db, events);
    applyEvents(db, events, testConfig);

    // Get incremental result
    const incrementalRollups = db.prepare(
      `SELECT day, provider, model, project, input, output, weighted FROM daily_rollups ORDER BY model`
    ).all();

    // Clear and rebuild
    db.exec('DELETE FROM daily_rollups');
    rebuildAll(db, testConfig);

    // Get rebuilt result
    const rebuiltRollups = db.prepare(
      `SELECT day, provider, model, project, input, output, weighted FROM daily_rollups ORDER BY model`
    ).all();

    // Should match
    assert.deepStrictEqual(rebuiltRollups, incrementalRollups, 'rebuildAll equals incremental');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollups preserve session manually-set columns on UPSERT', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'rollup-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    const ts = '2026-07-15T12:00:00Z';

    // Manually insert a session with tool_calls and first_prompt already set
    db.prepare(`
      INSERT INTO sessions
        (session_id, provider, project, started_at, ended_at, turns, models_json,
         input, output, cache_read, cache_creation, tool_calls, first_prompt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'sess-manual',
      'claude',
      'proj',
      ts,
      ts,
      0,
      '{}',
      0, 0, 0, 0,
      99,  // tool_calls manually set
      'What is the answer?'  // first_prompt manually set
    );

    // Now insert an event for this session
    const event = {
      requestId: 'req-1',
      provider: 'claude',
      sessionId: 'sess-manual',
      project: 'proj',
      model: 'claude-haiku',
      ts,
      input: 10,
      output: 20,
      cacheCreation: 0,
      cacheRead: 0,
      cacheCreation1h: 0,
      cacheCreation5m: 0,
      webSearch: 0,
      webFetch: 0,
      reasoningOutput: 0,
      isSubagent: 0
    };

    upsertEvents(db, [event]);
    applyEvents(db, [event], testConfig);

    // Verify tool_calls and first_prompt were preserved (not reset to 0)
    const session = db.prepare('SELECT tool_calls, first_prompt FROM sessions WHERE session_id = ?').get('sess-manual');
    assert.strictEqual(session.tool_calls, 99, 'tool_calls preserved');
    assert.strictEqual(session.first_prompt, 'What is the answer?', 'first_prompt preserved');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
