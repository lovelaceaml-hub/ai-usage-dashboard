import test from 'node:test';
import assert from 'node:assert';

import { poolStateFor, checkLayout } from '../dashboard/lane-planner/rules.js';

function claudeStatus({ sevenDay, fiveHour, sevenDayExpired = false, fiveHourExpired = false, stale = false } = {}) {
  return {
    providers: {
      claude: {
        stale,
        windows: [
          { key: 'five_hour', utilization: fiveHour, expired: fiveHourExpired, resetsAt: '2026-09-05T17:00:00Z' },
          { key: 'seven_day', utilization: sevenDay, expired: sevenDayExpired, resetsAt: '2026-09-09T06:00:00Z' },
          { key: 'seven_day_fable', utilization: sevenDay, expired: sevenDayExpired, resetsAt: '2026-09-09T06:00:00Z' },
        ],
      },
    },
  };
}

test('poolStateFor reads the worse of the two Claude windows', () => {
  const status = claudeStatus({ sevenDay: 17, fiveHour: 82 });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.percent, 82);
  assert.strictEqual(state.resetsAt, '2026-09-05T17:00:00Z');
});

test('poolStateFor still reports the known window\'s real number when the other window is unknown, rather than escalating to unknown', () => {
  const status = claudeStatus({ sevenDay: 95, fiveHour: 10, fiveHourExpired: true });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.percent, 95);
});

test('poolStateFor returns unknown, never zero, when the provider is missing from status.json', () => {
  const state = poolStateFor('sonnet-5', { providers: {} });
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.percent, null);
  assert.strictEqual(state.resetsAt, null);
  assert.match(state.reason, /missing/);
});

test('poolStateFor returns unknown, never zero, when every window for the model is expired', () => {
  const status = claudeStatus({ sevenDay: 0, fiveHour: 0, sevenDayExpired: true, fiveHourExpired: true });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.percent, null);
  assert.match(state.reason, /expired/);
});

test('poolStateFor returns unknown, never zero, when the provider itself is marked stale', () => {
  const status = claudeStatus({ sevenDay: 5, fiveHour: 5, stale: true });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, true);
  assert.match(state.reason, /stale/);
});

test('poolStateFor treats a missing window key as unknown rather than as a window reading 0', () => {
  const status = { providers: { codex: { stale: false, windows: [] } } };
  const state = poolStateFor('gpt-5.6-luna', status);
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.percent, null);
  assert.match(state.reason, /missing/);
});

test('poolStateFor returns unknown for a model id the catalog does not know', () => {
  const state = poolStateFor('made-up-model', { providers: {} });
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.percent, null);
});

test('checkLayout fires pool-full when a slot\'s model pool reads 100 percent', () => {
  const status = claudeStatus({ sevenDay: 100, fiveHour: 40 });
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'haiku-4-5' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-full'));
});

test('checkLayout fires pool-unknown when a slot\'s model pool cannot be read', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'haiku-4-5' } },
    ],
  };
  const warnings = checkLayout(layout, { providers: {} });
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-unknown'));
  assert.ok(!warnings.some((warning) => warning.code === 'pool-full'));
});

test('checkLayout fires fanout-on-opus-or-fable for Opus 5 in a writer slot, but not for Opus 5 as a reviewer', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'sonnet-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5', reviewer: { modelId: 'sonnet-5' } },
      { id: 'L9', role: 'integration', modelId: 'fable-5-1', completionReviewer: { modelId: 'opus-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'fanout-on-opus-or-fable'));
  assert.ok(
    !warnings.some((warning) => warning.slotId === 'L9:completionReviewer' && warning.code === 'fanout-on-opus-or-fable')
  );
});

test('checkLayout fires writer-grades-self when a lane\'s own model matches its reviewer\'s model', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'sonnet-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'writer-grades-self'));
});

test('checkLayout does not fire writer-grades-self when the reviewer model differs', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'opus-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'writer-grades-self'));
});

test('checkLayout fires fable-in-work-slot for Fable 5.1 dropped into a writer lane, but not for the integration lane\'s own model', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'fable-5-1', reviewer: { modelId: 'sonnet-5' } },
      { id: 'L9', role: 'integration', modelId: 'fable-5-1', completionReviewer: { modelId: 'opus-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'fable-in-work-slot'));
  assert.ok(!warnings.some((warning) => warning.slotId === 'L9' && warning.code === 'fable-in-work-slot'));
});

test('checkLayout fires fable-in-work-slot for Fable 5.1 used as a reviewer', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'fable-5-1' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L1:reviewer' && warning.code === 'fable-in-work-slot'));
});

test('checkLayout fires missing-critic when the layout has no critic lane', () => {
  const layout = {
    lanes: [{ id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'opus-5' } }],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.code === 'missing-critic' && warning.slotId === null));
});

test('checkLayout does not fire missing-critic when a critic lane is present', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'opus-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'missing-critic'));
});
