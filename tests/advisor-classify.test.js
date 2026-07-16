import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb, upsertEvents, applySessionFacts } from '../collector/lib/db.js';
import { applyEvents } from '../collector/lib/rollups.js';
import { classifySessions, tierOfModel } from '../collector/advisor/classify.js';
import { modelWeight, weightedTokens } from '../collector/lib/weighting.js';

const config = {
  providers: { claude: { enabled: true }, codex: { enabled: true } },
  modelWeights: {
    claude: { fable: 5.0, opus: 5.0, sonnet: 1.0, haiku: 0.25, default: 1.0 },
    codex: { default: 1.0, mini: 0.25 },
  },
  modelLadders: {
    claude: { T1: 'haiku', T2: 'sonnet', T3: 'opus' },
    codex: { T1: 'mini', T2: 'standard', T3: 'sol' },
  },
};

/** Recent ISO timestamp `minutesAgo` minutes back (keeps sessions inside the
 *  advisor's re-classify window regardless of when the test runs). */
function tsAgo(minutesAgo) {
  return new Date(Date.now() - minutesAgo * 60000).toISOString();
}

/** Build n events for one session/model, one minute apart. */
function makeEvents(sessionId, model, n, { output = 500, isSubagent = 0, provider = 'claude' } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    provider,
    sessionId,
    project: 'test-proj',
    model,
    ts: tsAgo(60 - i),
    requestId: `${sessionId}-req-${isSubagent}-${i}`,
    input: 100,
    output,
    cacheCreation: 50,
    cacheRead: 1000,
    isSubagent,
  }));
}

function seed(db, events) {
  upsertEvents(db, events);
  applyEvents(db, events, config);
}

function withDb(fn) {
  const tmp = mkdtempSync(join(os.tmpdir(), 'classify-test-'));
  const db = openDb(join(tmp, 'test.db'));
  try {
    fn(db);
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

test('tierOfModel: ladder-name match, then weight fallback for unlisted models', () => {
  assert.strictEqual(tierOfModel(config, 'claude', 'claude-haiku-4-5-20251001'), 'T1');
  assert.strictEqual(tierOfModel(config, 'claude', 'claude-sonnet-5'), 'T2');
  assert.strictEqual(tierOfModel(config, 'claude', 'claude-opus-4-8'), 'T3');
  // fable matches no ladder name but weighs 5.0 = opus -> T3
  assert.strictEqual(tierOfModel(config, 'claude', 'claude-fable-5'), 'T3');
  assert.strictEqual(tierOfModel(config, 'codex', 'gpt-5.6-sol'), 'T3');
  assert.strictEqual(tierOfModel(config, 'codex', 'gpt-5.6-codex-mini'), 'T1');
  // terra matches nothing, default weight 1.0 = "standard"'s weight -> T2
  assert.strictEqual(tierOfModel(config, 'codex', 'gpt-5.6-terra'), 'T2');
});

test('classify: tiny opus session -> T1, recommends haiku, savings by weight ratio', () => {
  withDb((db) => {
    seed(db, makeEvents('s-tiny', 'claude-opus-4-8', 3, { output: 400 }));

    const { classified } = classifySessions(db, config);
    assert.strictEqual(classified, 1);

    const row = db.prepare('SELECT * FROM advisor_sessions WHERE session_id = ?').get('s-tiny');
    assert.ok(row, 'verdict stored');
    assert.strictEqual(row.actual_model, 'claude-opus-4-8');
    assert.strictEqual(row.adequate_tier, 'T1');
    assert.strictEqual(row.recommended_model, 'haiku');

    // weighted_used must equal the shared formula over the session's events
    const expectedUsed = weightedTokens(
      { input: 300, output: 1200, cacheCreation: 150 },
      modelWeight(config, 'claude', 'claude-opus-4-8')
    );
    assert.strictEqual(Number(row.weighted_used), expectedUsed);

    // savings ratio: haiku weight 0.25 vs opus 5.0
    const expectedIfAdequate = Math.round((expectedUsed * 0.25) / 5.0);
    assert.strictEqual(Number(row.weighted_if_adequate), expectedIfAdequate);

    const reasons = JSON.parse(row.reasons_json);
    assert.ok(reasons.length >= 1 && reasons[0].length > 20, 'plain-English reason stored');
  });
});

test('classify: subagent-heavy fable session -> T3 justified, zero savings', () => {
  withDb((db) => {
    seed(db, [
      ...makeEvents('s-heavy', 'claude-fable-5', 6, { output: 3000 }),
      ...makeEvents('s-heavy', 'claude-fable-5', 4, { output: 2000, isSubagent: 1 }),
    ]);

    classifySessions(db, config);
    const row = db.prepare('SELECT * FROM advisor_sessions WHERE session_id = ?').get('s-heavy');
    assert.strictEqual(row.adequate_tier, 'T3');
    assert.strictEqual(row.recommended_model, 'claude-fable-5', 'justified keeps the actual model');
    assert.strictEqual(
      Number(row.weighted_used),
      Number(row.weighted_if_adequate),
      'no savings when justified'
    );
  });
});

test('classify: sessions under 2 turns are skipped', () => {
  withDb((db) => {
    seed(db, makeEvents('s-one', 'claude-sonnet-5', 1));
    const { classified, skipped } = classifySessions(db, config);
    assert.strictEqual(classified, 0);
    assert.strictEqual(skipped, 1);
    const row = db.prepare('SELECT * FROM advisor_sessions WHERE session_id = ?').get('s-one');
    assert.strictEqual(row, undefined, 'no verdict row');
  });
});

test('classify: a session is re-classified as it grows', () => {
  withDb((db) => {
    seed(db, makeEvents('s-grow', 'claude-opus-4-8', 3, { output: 300 }));
    classifySessions(db, config);
    let row = db.prepare('SELECT * FROM advisor_sessions WHERE session_id = ?').get('s-grow');
    assert.strictEqual(row.adequate_tier, 'T1', 'starts tiny');

    // the session keeps going: 27 more turns arrive
    seed(db, makeEvents('s-grow2', 'claude-opus-4-8', 0)); // no-op guard
    const more = Array.from({ length: 27 }, (_, i) => ({
      provider: 'claude',
      sessionId: 's-grow',
      project: 'test-proj',
      model: 'claude-opus-4-8',
      ts: tsAgo(30 - i * 0.5),
      requestId: `s-grow-more-${i}`,
      input: 100,
      output: 800,
      cacheCreation: 50,
      cacheRead: 1000,
      isSubagent: 0,
    }));
    seed(db, more);

    classifySessions(db, config);
    row = db.prepare('SELECT * FROM advisor_sessions WHERE session_id = ?').get('s-grow');
    assert.strictEqual(row.adequate_tier, 'T3', '30 turns now justify a top model');
    assert.strictEqual(row.recommended_model, 'claude-opus-4-8');
  });
});

test('classify: light first prompt tips a small sonnet session to T1', () => {
  withDb((db) => {
    seed(db, makeEvents('s-light', 'claude-sonnet-5', 7, { output: 1200 }));
    applySessionFacts(db, [{
      sessionId: 's-light',
      provider: 'claude',
      toolCalls: 3,
      filesEdited: ['/x/readme.md'],
      firstPrompt: 'Fix the typo in the readme and rename the badge.',
      firstPromptTs: tsAgo(60),
    }]);

    classifySessions(db, config);
    const row = db.prepare('SELECT * FROM advisor_sessions WHERE session_id = ?').get('s-light');
    assert.strictEqual(row.adequate_tier, 'T1');
    assert.strictEqual(row.recommended_model, 'haiku');
    assert.strictEqual(row.confidence, 'low', 'keyword-driven verdicts are low confidence');
  });
});

test('classify: codex sessions use the codex ladder', () => {
  withDb((db) => {
    seed(db, makeEvents('s-codex', 'gpt-5.6-sol', 3, { output: 400, provider: 'codex' }));
    classifySessions(db, config);
    const row = db.prepare('SELECT * FROM advisor_sessions WHERE session_id = ?').get('s-codex');
    assert.strictEqual(row.adequate_tier, 'T1');
    assert.strictEqual(row.recommended_model, 'mini');
    // mini 0.25 vs sol default 1.0
    const used = Number(row.weighted_used);
    assert.strictEqual(Number(row.weighted_if_adequate), Math.round(used * 0.25));
  });
});
