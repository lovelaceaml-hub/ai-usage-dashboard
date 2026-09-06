import test from 'node:test';
import assert from 'node:assert';

import { poolStateFor, checkLayout } from '../dashboard/lane-planner/rules.js';
import { PRESETS } from '../dashboard/lane-planner/catalog.js';

function claudeStatus({
  sevenDay,
  fiveHour,
  sevenDayExpired = false,
  fiveHourExpired = false,
  stale = false,
  fiveHourSuspect = false,
  sevenDaySuspect = false,
  fiveHourResetsFriendly = null,
  fiveHourResetsCountdown = null,
} = {}) {
  return {
    providers: {
      claude: {
        stale,
        windows: [
          {
            key: 'five_hour',
            utilization: fiveHour,
            expired: fiveHourExpired,
            suspect: fiveHourSuspect,
            resetsAt: '2026-09-05T17:00:00Z',
            resetsFriendly: fiveHourResetsFriendly,
            resetsCountdown: fiveHourResetsCountdown,
          },
          { key: 'seven_day', utilization: sevenDay, expired: sevenDayExpired, suspect: sevenDaySuspect, resetsAt: '2026-09-09T06:00:00Z' },
          { key: 'seven_day_fable', utilization: sevenDay, expired: sevenDayExpired, suspect: sevenDaySuspect, resetsAt: '2026-09-09T06:00:00Z' },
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

test('poolStateFor returns unknown, never zero, when every window for the model is marked suspect', () => {
  const status = claudeStatus({ sevenDay: 91, fiveHour: 88, sevenDaySuspect: true, fiveHourSuspect: true });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.percent, null);
  assert.match(state.reason, /suspect/);
});

test('poolStateFor carries resetsFriendly and resetsCountdown through from the winning window', () => {
  const status = claudeStatus({
    sevenDay: 17,
    fiveHour: 82,
    fiveHourResetsFriendly: 'Mon 3:18 PM',
    fiveHourResetsCountdown: 'in 2d 5h',
  });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.percent, 82);
  assert.strictEqual(state.resetsAt, '2026-09-05T17:00:00Z');
  assert.strictEqual(state.resetsFriendly, 'Mon 3:18 PM');
  assert.strictEqual(state.resetsCountdown, 'in 2d 5h');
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

test('checkLayout fires pool-unknown, never a percent, when a slot\'s model pool is marked suspect', () => {
  const status = claudeStatus({ sevenDay: 91, fiveHour: 88, sevenDaySuspect: true, fiveHourSuspect: true });
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'haiku-4-5' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  const laneWarning = warnings.find((warning) => warning.slotId === 'L1');
  assert.strictEqual(laneWarning.code, 'pool-unknown');
  assert.match(laneWarning.message, /suspect/);
  assert.ok(!warnings.some((warning) => warning.code === 'pool-full'));
  assert.ok(!/\d+ percent/.test(laneWarning.message));
});

test('checkLayout\'s pool-full message prefers resetsFriendly and resetsCountdown when the window supplies them', () => {
  const status = claudeStatus({
    sevenDay: 40,
    fiveHour: 100,
    fiveHourResetsFriendly: 'Mon 3:18 PM',
    fiveHourResetsCountdown: 'in 2d 5h',
  });
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'haiku-4-5' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  const laneWarning = warnings.find((warning) => warning.slotId === 'L1' && warning.code === 'pool-full');
  assert.ok(laneWarning);
  assert.match(laneWarning.message, /resets Mon 3:18 PM \(in 2d 5h\)/);
  assert.ok(!laneWarning.message.includes('2026-09-05T17:00:00Z'));
});

test('checkLayout\'s pool-full message falls back to the raw resetsAt when resetsFriendly is absent', () => {
  const status = claudeStatus({ sevenDay: 40, fiveHour: 100 });
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'haiku-4-5' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  const laneWarning = warnings.find((warning) => warning.slotId === 'L1' && warning.code === 'pool-full');
  assert.ok(laneWarning);
  assert.match(laneWarning.message, /resets 2026-09-05T17:00:00Z/);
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

// ---------------------------------------------------------------------
// role-not-allowed
// ---------------------------------------------------------------------

test('checkLayout fires role-not-allowed when Gemini 3.1 Pro sits in a reviewer slot', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'gemini-3.1-pro' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  const warning = warnings.find((entry) => entry.slotId === 'L1:reviewer' && entry.code === 'role-not-allowed');
  assert.ok(warning);
  assert.match(warning.message, /Gemini 3\.1 Pro/);
  assert.match(warning.message, /reviewer/);
});

test('checkLayout fires role-not-allowed when GPT-5.6 Terra sits in a writer slot', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'gpt-5.6-terra' },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'role-not-allowed'));
});

test('checkLayout fires role-not-allowed when GPT-5.6 Luna sits in a critic slot', () => {
  const layout = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'gpt-5.6-luna' }],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L0' && warning.code === 'role-not-allowed'));
});

test('checkLayout does not fire role-not-allowed when Sonnet 5 sits in a reviewer slot', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5', reviewer: { modelId: 'sonnet-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.slotId === 'L1:reviewer' && warning.code === 'role-not-allowed'));
});

test('checkLayout emits no role-not-allowed for a null or empty modelId', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: null },
      { id: 'L2', role: 'writer', modelId: '' },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'role-not-allowed'));
});

test('checkLayout emits no role-not-allowed for the "Last run shape" preset (Opus critic, Fable integration)', () => {
  const preset = PRESETS.find((entry) => entry.id === 'last-run-shape');
  const layout = {
    lanes: preset.lanes.map((lane, index) => ({ ...lane, id: `L${index}` })),
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'role-not-allowed'));
});

// ---------------------------------------------------------------------
// pool-unknown partial: one gating window unreadable, the other known
// ---------------------------------------------------------------------

test('poolStateFor reports partial when one configured window is missing and the other reads 24 percent', () => {
  const status = {
    providers: {
      claude: {
        stale: false,
        windows: [{ key: 'five_hour', utilization: 24, resetsAt: '2026-09-05T17:00:00Z' }],
      },
    },
  };
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.percent, 24);
  assert.strictEqual(state.partial, true);
  assert.strictEqual(state.partialWindowKey, 'seven_day');
  assert.match(state.partialReason, /missing/);
});

test('checkLayout pushes pool-unknown for the partial case (one window missing, the other at 24 percent)', () => {
  const status = {
    providers: {
      claude: {
        stale: false,
        windows: [{ key: 'five_hour', utilization: 24, resetsAt: '2026-09-05T17:00:00Z' }],
      },
    },
  };
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-unknown'));
  assert.ok(!warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-full'));
});

test('poolStateFor and checkLayout report both pool-full and pool-unknown when one window is suspect and the other is at 100', () => {
  const status = claudeStatus({ sevenDay: 91, fiveHour: 100, sevenDaySuspect: true });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.percent, 100);
  assert.strictEqual(state.partial, true);
  assert.strictEqual(state.partialWindowKey, 'seven_day');

  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-full'));
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-unknown'));
});

test('poolStateFor and checkLayout emit no pool-unknown or partial when both windows are readable', () => {
  const status = claudeStatus({ sevenDay: 50, fiveHour: 40 });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.partial, false);
  assert.strictEqual(state.partialWindowKey, null);

  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(!warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-unknown'));
});

test('checkLayout does not fire fanout-on-opus-or-fable for Opus 5 in a critic slot (F6, 2026-09-06), but still does for a researcher slot', () => {
  const layout = {
    schemaVersion: 1, runner: 'coordinator', coordinator: { modelId: 'fable-5-1' },
    lanes: [
      { id: 'L0', role: 'critic', title: 'Attack this plan', modelId: 'opus-5', effort: 'high', readOnly: true, dependsOn: [] },
      { id: 'L1', role: 'researcher', title: 'Dig', modelId: 'opus-5', effort: 'high', dependsOn: [] },
    ],
    overrides: [],
  };
  const warnings = checkLayout(layout, { providers: {} });
  assert.ok(!warnings.some((w) => w.slotId === 'L0' && w.code === 'fanout-on-opus-or-fable'));
  assert.ok(warnings.some((w) => w.slotId === 'L1' && w.code === 'fanout-on-opus-or-fable'));
});
