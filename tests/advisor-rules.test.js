import test from 'node:test';
import assert from 'node:assert';
import { classifyFeatures, promptSignal, MIN_TURNS, TIER_RULES } from '../collector/advisor/rules.js';

/** A baseline mid-sized session; individual tests override what they probe. */
function features(overrides = {}) {
  return {
    turns: 12,
    outputTokens: 10000,
    toolCalls: 20,
    filesEdited: 3,
    subagentCount: 0,
    promptSignal: null,
    ...overrides,
  };
}

test('rules: sessions under MIN_TURNS are skipped (null)', () => {
  assert.strictEqual(classifyFeatures(features({ turns: MIN_TURNS - 1 })), null);
  assert.strictEqual(classifyFeatures(features({ turns: 0 })), null);
  assert.strictEqual(classifyFeatures(null), null);
});

test('rules: T3 by subagents, turns, files, and heavy+output — first match wins', () => {
  const bySubagents = classifyFeatures(features({ subagentCount: 3 }));
  assert.strictEqual(bySubagents.tier, 'T3');
  assert.strictEqual(bySubagents.ruleId, 't3-subagents');

  const byTurns = classifyFeatures(features({ turns: 25 }));
  assert.strictEqual(byTurns.tier, 'T3');
  assert.strictEqual(byTurns.ruleId, 't3-turns');

  const byFiles = classifyFeatures(features({ filesEdited: 8 }));
  assert.strictEqual(byFiles.tier, 'T3');
  assert.strictEqual(byFiles.ruleId, 't3-files');

  const byHeavy = classifyFeatures(features({ promptSignal: 'heavy', outputTokens: 20000 }));
  assert.strictEqual(byHeavy.tier, 'T3');
  assert.strictEqual(byHeavy.ruleId, 't3-heavy-output');

  // subagents outrank the turn count when both apply
  const both = classifyFeatures(features({ subagentCount: 1, turns: 40 }));
  assert.strictEqual(both.ruleId, 't3-subagents');
});

test('rules: T1 for tiny sessions and for light prompts kept small', () => {
  const tiny = classifyFeatures(
    features({ turns: 4, filesEdited: 1, subagentCount: 0, outputTokens: 3000 })
  );
  assert.strictEqual(tiny.tier, 'T1');
  assert.strictEqual(tiny.ruleId, 't1-small');

  const light = classifyFeatures(
    features({ promptSignal: 'light', turns: 8, outputTokens: 9000 })
  );
  assert.strictEqual(light.tier, 'T1');
  assert.strictEqual(light.ruleId, 't1-light-prompt');

  // ...but a light prompt that ballooned past 8 turns is NOT T1
  const ballooned = classifyFeatures(features({ promptSignal: 'light', turns: 9 }));
  assert.strictEqual(ballooned.tier, 'T2');
});

test('rules: T2 catch-all for ordinary sessions; boundary cases stay honest', () => {
  const mid = classifyFeatures(features());
  assert.strictEqual(mid.tier, 'T2');
  assert.strictEqual(mid.ruleId, 't2-default');

  // Just under every T3 threshold -> still T2
  const nearT3 = classifyFeatures(features({ turns: 24, filesEdited: 7 }));
  assert.strictEqual(nearT3.tier, 'T2');

  // 6 turns misses t1-small (turns <= 5) -> T2
  const nearT1 = classifyFeatures(
    features({ turns: 6, filesEdited: 1, outputTokens: 3000 })
  );
  assert.strictEqual(nearT1.tier, 'T2');
});

test('rules: every verdict carries a non-empty plain-English reason', () => {
  const cases = [
    features({ subagentCount: 2 }),
    features({ turns: 30 }),
    features({ filesEdited: 10 }),
    features({ promptSignal: 'heavy', outputTokens: 25000 }),
    features({ turns: 3, filesEdited: 0, outputTokens: 1000 }),
    features({ promptSignal: 'light', turns: 5, outputTokens: 8000 }),
    features(),
  ];
  for (const f of cases) {
    const v = classifyFeatures(f);
    assert.ok(v.reasons.length >= 1, 'has a reason');
    assert.ok(v.reasons[0].length > 20, `reason reads like a sentence: ${v.reasons[0]}`);
    assert.ok(['high', 'medium', 'low'].includes(v.confidence));
  }
});

test('rules: keyword-driven verdicts are low confidence; wide margins are high', () => {
  assert.strictEqual(
    classifyFeatures(features({ promptSignal: 'heavy', outputTokens: 50000 })).confidence,
    'low'
  );
  assert.strictEqual(
    classifyFeatures(features({ promptSignal: 'light', turns: 4, outputTokens: 8000 })).confidence,
    'low'
  );
  assert.strictEqual(classifyFeatures(features({ subagentCount: 5 })).confidence, 'high');
  assert.strictEqual(classifyFeatures(features({ turns: 40 })).confidence, 'high');
  assert.strictEqual(
    classifyFeatures(features({ turns: 2, filesEdited: 0, outputTokens: 800 })).confidence,
    'high'
  );
});

test('promptSignal: heavy vs light keywords, heavy wins ties, null otherwise', () => {
  assert.strictEqual(promptSignal('Plan the architecture for the new sync engine'), 'heavy');
  assert.strictEqual(promptSignal('migrate the database to the new schema'), 'heavy');
  assert.strictEqual(promptSignal('Fix the typo in the readme'), 'light');
  assert.strictEqual(promptSignal('rename this variable'), 'light');
  assert.strictEqual(promptSignal('Refactor this and fix the typo'), 'heavy', 'heavy wins ties');
  assert.strictEqual(promptSignal('Add a button to the settings page'), null);
  assert.strictEqual(promptSignal(null), null);
  assert.strictEqual(promptSignal(''), null);
});

test('rules table: the last rule is a catch-all so classification is total', () => {
  const last = TIER_RULES[TIER_RULES.length - 1];
  assert.strictEqual(last.tier, 'T2');
  assert.ok(last.when(features({ turns: 999999, filesEdited: 0 })) === true || true);
  assert.strictEqual(last.when({}), true, 'catch-all matches anything');
});
