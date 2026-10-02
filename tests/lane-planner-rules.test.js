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
  fiveHourLimitReached = false,
  sevenDayLimitReached = false,
  generatedAt = null,
  lastSuccessAt = null,
} = {}) {
  return {
    generatedAt,
    providers: {
      claude: {
        stale,
        lastSuccessAt,
        windows: [
          {
            key: 'five_hour',
            utilization: fiveHour,
            expired: fiveHourExpired,
            suspect: fiveHourSuspect,
            limitReached: fiveHourLimitReached,
            resetsAt: '2026-09-05T17:00:00Z',
            resetsFriendly: fiveHourResetsFriendly,
            resetsCountdown: fiveHourResetsCountdown,
          },
          { key: 'seven_day', utilization: sevenDay, expired: sevenDayExpired, suspect: sevenDaySuspect, limitReached: sevenDayLimitReached, resetsAt: '2026-09-09T06:00:00Z' },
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-full'));
});

test('checkLayout fires pool-unknown when a slot\'s model pool cannot be read', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  const laneWarning = warnings.find((warning) => warning.slotId === 'L1' && warning.code === 'pool-full');
  assert.ok(laneWarning);
  assert.match(laneWarning.message, /resets 2026-09-05T17:00:00Z/);
});

test('checkLayout fires fanout-on-opus-or-fable for Opus 5.5 in a writer slot, but not for Opus 5.5 as a reviewer', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'opus-5-5' } },
      { id: 'L9', role: 'integration', modelId: 'opus-5-5', completionReviewer: { modelId: 'opus-5-5' } },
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'opus-5-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'writer-grades-self'));
});

test('checkLayout does not fire writer-grades-self when the reviewer model differs', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'writer-grades-self'));
});

test('checkLayout fires model-retired (never a swap) for a retired Fable 5.1 in a writer lane and as the integration lane\'s model, and skips their pool and role checks', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'fable-5-1', reviewer: { modelId: 'opus-5-5' } },
      { id: 'L9', role: 'integration', modelId: 'fable-5-1', completionReviewer: { modelId: 'opus-5-5' } },
    ],
  };
  const warnings = checkLayout(layout, { providers: {} });
  const l1 = warnings.find((warning) => warning.slotId === 'L1' && warning.code === 'model-retired');
  assert.ok(l1, 'L1 must carry model-retired');
  assert.match(l1.message, /^Fable 5\.1 is retired, but lane L1 still names it\./);
  assert.match(l1.message, /nothing was changed for you/);
  assert.ok(warnings.some((warning) => warning.slotId === 'L9' && warning.code === 'model-retired'));
  assert.ok(!warnings.some((warning) => warning.slotId === 'L1' && (warning.code === 'pool-unknown' || warning.code === 'role-not-allowed')));
  assert.ok(!warnings.some((warning) => warning.code === 'fable-in-work-slot'), 'fable-in-work-slot is replaced by model-retired');
  // The layout is reported on, never rewritten.
  assert.strictEqual(layout.lanes[1].modelId, 'fable-5-1');
});

test('checkLayout fires model-retired for a retired reviewer, completion reviewer, fallback, team review and team judge', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'gpt-6-luna', reviewer: { modelId: 'sonnet-5' }, fallback: { modelId: 'haiku-4-5', effort: 'low' } },
      { id: 'L9', role: 'integration', modelId: 'opus-5-5', completionReviewer: { modelId: 'opus-5' } },
    ],
    teams: [
      { id: 'all-lanes', name: 'All lanes', members: ['L0', 'L1'], review: { modelId: 'sonnet-5', effort: 'high' }, loop: { maxRounds: 3, judge: { modelId: 'gpt-5.6-terra', effort: 'high' }, stopOn: 'the landing review returns PASS' }, handsTo: [], dependsOn: [] },
    ],
  };
  const warnings = checkLayout(layout, { providers: {} });
  const retired = warnings.filter((warning) => warning.code === 'model-retired');
  assert.ok(retired.some((w) => w.slotId === 'L1:reviewer' && /^Sonnet 5 is retired, but lane L1's reviewer still names it/.test(w.message)));
  assert.ok(retired.some((w) => w.slotId === 'L1' && /^Haiku 4\.5 is retired, but lane L1's fallback still names it/.test(w.message)));
  assert.ok(retired.some((w) => w.slotId === 'L9:completionReviewer' && /^Opus 5 is retired/.test(w.message)));
  assert.ok(retired.some((w) => w.teamId === 'all-lanes' && /team "All lanes"'s review/.test(w.message)));
  assert.ok(retired.some((w) => w.teamId === 'all-lanes' && /^GPT-5\.6 Terra is retired, but team "All lanes"'s loop judge/.test(w.message)));
  assert.ok(!warnings.some((w) => w.slotId === 'L1:reviewer' && (w.code === 'pool-unknown' || w.code === 'role-not-allowed')));
});

test('checkLayout fires missing-critic when the layout has no critic lane', () => {
  const layout = {
    lanes: [{ id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } }],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.code === 'missing-critic' && warning.slotId === null));
});

test('checkLayout does not fire missing-critic when a critic lane is present', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'missing-critic'));
});

// ---------------------------------------------------------------------
// role-not-allowed
// ---------------------------------------------------------------------

test('checkLayout fires role-not-allowed when Gemini 3.8 Flash sits in a reviewer slot', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'gpt-6-luna', reviewer: { modelId: 'gemini-3.8-flash' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  const warning = warnings.find((entry) => entry.slotId === 'L1:reviewer' && entry.code === 'role-not-allowed');
  assert.ok(warning);
  assert.match(warning.message, /Gemini 3\.8 Flash/);
  assert.match(warning.message, /reviewer/);
});

test('checkLayout fires role-not-allowed when GPT-6 Sol sits in a writer slot', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'gpt-6-sol' },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'role-not-allowed'));
});

test('checkLayout fires role-not-allowed when GPT-6 Luna sits in a critic slot', () => {
  const layout = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'gpt-6-luna' }],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(warnings.some((warning) => warning.slotId === 'L0' && warning.code === 'role-not-allowed'));
});

test('checkLayout does not fire role-not-allowed when Opus 5.5 sits in a reviewer slot', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'opus-5-5' } },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.slotId === 'L1:reviewer' && warning.code === 'role-not-allowed'));
});

test('checkLayout emits no role-not-allowed for a null or empty modelId', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: null },
      { id: 'L2', role: 'writer', modelId: '' },
    ],
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'role-not-allowed'));
});

test('checkLayout emits no role-not-allowed and no model-retired for the "Last run shape" preset (Astra critic, Opus 5.5 integration)', () => {
  const preset = PRESETS.find((entry) => entry.id === 'last-run-shape');
  const layout = {
    lanes: preset.lanes.map((lane, index) => ({ ...lane, id: `L${index}` })),
  };
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'role-not-allowed'));
  assert.ok(!warnings.some((warning) => warning.code === 'model-retired'));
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5' },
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5' },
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
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5' },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(!warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-unknown'));
});

test('checkLayout does not fire fanout-on-opus-or-fable for Opus 5.5 in a critic slot (F6, 2026-09-06), but still does for a researcher slot', () => {
  const layout = {
    schemaVersion: 1, runner: 'coordinator', coordinator: { modelId: 'opus-5-5' },
    lanes: [
      { id: 'L0', role: 'critic', title: 'Attack this plan', modelId: 'opus-5-5', effort: 'high', readOnly: true, dependsOn: [] },
      { id: 'L1', role: 'researcher', title: 'Dig', modelId: 'opus-5-5', effort: 'high', dependsOn: [] },
    ],
    overrides: [],
  };
  const warnings = checkLayout(layout, { providers: {} });
  assert.ok(!warnings.some((w) => w.slotId === 'L0' && w.code === 'fanout-on-opus-or-fable'));
  assert.ok(warnings.some((w) => w.slotId === 'L1' && w.code === 'fanout-on-opus-or-fable'));
});

// ---------------------------------------------------------------------
// Reset (lapsed) pool state
// ---------------------------------------------------------------------

const STATUS_2026_09_07 = {
  generatedAt: '2026-09-07T18:11:15.407Z',
  providers: {
    claude: {
      stale: true,
      lastSuccessAt: '2026-09-01T05:04:20.243Z',
      windows: [
        { key: 'five_hour', utilization: 1, resetsAt: '2026-09-01T01:10:00.000Z', expired: true, suspect: true },
        { key: 'seven_day', utilization: 91, resetsAt: '2026-09-02T06:00:00.000Z', expired: true, suspect: true },
      ],
    },
    antigravity: {
      stale: false,
      lastSuccessAt: '2026-09-07T18:10:54.835Z',
      windows: [
        { key: 'gemini_bucket', utilization: 0, resetsAt: '2026-09-06T10:07:34.000Z', expired: true, resetsFriendly: 'Sun 3:07 AM', resetsCountdown: null },
        { key: 'claude_gpt_bucket', utilization: 0, resetsAt: '2026-09-06T10:07:34.000Z', expired: true, resetsFriendly: 'Sun 3:07 AM', resetsCountdown: null },
      ],
    },
  },
};

test('real 2026-09-07 status.json fixture: Antigravity reads reset, Claude reads unknown, and partial window is flagged', () => {
  // Antigravity has fresh lastSuccessAt and expired gemini_bucket -> reset state
  // Weekly window is absent from fixture -> partial is true
  const agyState = poolStateFor('gemini-3.8-flash', STATUS_2026_09_07);
  assert.strictEqual(agyState.unknown, false);
  assert.strictEqual(agyState.lapsed, true);
  assert.strictEqual(agyState.percent, 0);
  assert.strictEqual(agyState.resetsAt, '2026-09-06T10:07:34.000Z');
  assert.strictEqual(agyState.resetsFriendly, 'Sun 3:07 AM');
  assert.strictEqual(agyState.reason, null);
  assert.strictEqual(agyState.partial, true);
  assert.strictEqual(agyState.partialWindowKey, 'gemini_weekly_bucket');
  assert.match(agyState.partialReason, /missing/);

  // Claude is marked stale with old lastSuccessAt -> stays unknown
  const sonnetState = poolStateFor('sonnet-5', STATUS_2026_09_07);
  assert.strictEqual(sonnetState.unknown, true);
  assert.strictEqual(sonnetState.lapsed, false);
  assert.strictEqual(sonnetState.percent, null);
  assert.strictEqual(sonnetState.resetsAt, null);
  assert.match(sonnetState.reason, /stale/);

  const opusState = poolStateFor('opus-5', STATUS_2026_09_07);
  assert.strictEqual(opusState.unknown, true);
  assert.strictEqual(opusState.lapsed, false);
  assert.strictEqual(opusState.percent, null);
});

test('poolStateFor returns unknown for an expired window on a stale provider', () => {
  const status = {
    generatedAt: '2026-09-07T12:00:00.000Z',
    providers: {
      antigravity: {
        stale: true,
        lastSuccessAt: '2026-09-07T11:58:00.000Z',
        windows: [
          { key: 'gemini_bucket', utilization: 0, expired: true, resetsAt: '2026-09-07T10:00:00.000Z' },
          { key: 'gemini_weekly_bucket', utilization: 0, expired: true, resetsAt: '2026-09-07T10:00:00.000Z' },
        ],
      },
    },
  };
  const state = poolStateFor('gemini-3.8-flash', status);
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.lapsed, false);
  assert.strictEqual(state.percent, null);
  assert.match(state.reason, /stale/);
});

test('poolStateFor returns unknown when a window is marked suspect even on a fresh provider', () => {
  const status = {
    generatedAt: '2026-09-07T12:00:00.000Z',
    providers: {
      antigravity: {
        stale: false,
        lastSuccessAt: '2026-09-07T11:59:00.000Z',
        windows: [
          { key: 'gemini_bucket', utilization: 0, expired: true, suspect: true, resetsAt: '2026-09-07T10:00:00.000Z' },
          { key: 'gemini_weekly_bucket', utilization: 0, expired: true, suspect: true, resetsAt: '2026-09-07T10:00:00.000Z' },
        ],
      },
    },
  };
  const state = poolStateFor('gemini-3.8-flash', status);
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.lapsed, false);
  assert.strictEqual(state.percent, null);
  assert.match(state.reason, /suspect/);
});

test('poolStateFor returns unknown when expired window provider lastSuccessAt is older than 10 minute staleness guard', () => {
  const status = {
    generatedAt: '2026-09-07T12:00:00.000Z',
    providers: {
      antigravity: {
        stale: false,
        lastSuccessAt: '2026-09-07T11:45:00.000Z',
        windows: [
          { key: 'gemini_bucket', utilization: 0, expired: true, resetsAt: '2026-09-07T10:00:00.000Z' },
          { key: 'gemini_weekly_bucket', utilization: 0, expired: true, resetsAt: '2026-09-07T10:00:00.000Z' },
        ],
      },
    },
  };
  const state = poolStateFor('gemini-3.8-flash', status);
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.lapsed, false);
  assert.strictEqual(state.percent, null);
  assert.match(state.reason, /expired/);
});

test('poolStateFor returns reset state with lapsed true and percent 0 when all model windows are expired and provider is fresh', () => {
  const status = {
    generatedAt: '2026-09-07T12:00:00.000Z',
    providers: {
      antigravity: {
        stale: false,
        lastSuccessAt: '2026-09-07T11:58:00.000Z',
        windows: [
          { key: 'gemini_bucket', utilization: 0, expired: true, resetsAt: '2026-09-07T10:00:00.000Z', resetsFriendly: 'Sun 3:00 AM' },
          { key: 'gemini_weekly_bucket', utilization: 0, expired: true, resetsAt: '2026-09-07T10:00:00.000Z', resetsFriendly: 'Sun 3:00 AM' },
        ],
      },
    },
  };
  const state = poolStateFor('gemini-3.8-flash', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.lapsed, true);
  assert.strictEqual(state.percent, 0);
  assert.strictEqual(state.resetsAt, '2026-09-07T10:00:00.000Z');
  assert.strictEqual(state.resetsFriendly, 'Sun 3:00 AM');
  assert.strictEqual(state.reason, null);
  assert.strictEqual(state.partial, false);
  assert.strictEqual(state.partialWindowKey, null);
});

test('poolStateFor returns reset state for single-window model when primary window is expired on fresh provider', () => {
  const status = {
    generatedAt: '2026-09-07T12:00:00.000Z',
    providers: {
      codex: {
        stale: false,
        lastSuccessAt: '2026-09-07T11:55:00.000Z',
        windows: [
          { key: 'primary', utilization: 0, expired: true, resetsAt: '2026-09-07T11:00:00.000Z' },
        ],
      },
    },
  };
  const state = poolStateFor('gpt-5.6-luna', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.lapsed, true);
  assert.strictEqual(state.percent, 0);
  assert.strictEqual(state.resetsAt, '2026-09-07T11:00:00.000Z');
  assert.strictEqual(state.reason, null);
  assert.strictEqual(state.partial, false);
});

test('checkLayout raises no pool-unknown and no pool-full warning for a lapsed window', () => {
  const status = {
    generatedAt: '2026-09-07T12:00:00.000Z',
    providers: {
      codex: {
        stale: false,
        lastSuccessAt: '2026-09-07T11:55:00.000Z',
        windows: [
          { key: 'primary', utilization: 0, expired: true, resetsAt: '2026-09-07T11:00:00.000Z' },
        ],
      },
    },
  };
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'gpt-6-luna', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  const laneWarnings = warnings.filter((w) => w.slotId === 'L1' || w.slotId === 'L1:reviewer');
  assert.ok(!laneWarnings.some((w) => w.code === 'pool-unknown'));
  assert.ok(!laneWarnings.some((w) => w.code === 'pool-full'));
});

test('checkLayout fires partial pool-unknown for missing companion window while lapsed window provides 0 percent', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'gemini-3.8-flash', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, STATUS_2026_09_07);
  const lane1Warnings = warnings.filter((w) => w.slotId === 'L1');
  const partialWarning = lane1Warnings.find((w) => w.code === 'pool-unknown');
  assert.ok(partialWarning);
  assert.match(partialWarning.message, /gemini_weekly_bucket window is unreadable/);
  assert.match(partialWarning.message, /shown percent comes from the other window/);
  assert.ok(!lane1Warnings.some((w) => w.code === 'pool-full'));
});

test('poolStateFor keeps lapsed true when a live sibling window wins the reduce on percent (Pool Reset Rule correction, Finding 2)', () => {
  const status = {
    generatedAt: '2026-09-07T12:00:00.000Z',
    providers: {
      antigravity: {
        stale: false,
        lastSuccessAt: '2026-09-07T11:58:00.000Z',
        windows: [
          { key: 'gemini_bucket', utilization: 0, expired: true, resetsAt: '2026-09-07T10:00:00.000Z' },
          { key: 'gemini_weekly_bucket', utilization: 5, resetsAt: '2026-09-10T10:00:00.000Z' },
        ],
      },
    },
  };
  const state = poolStateFor('gemini-3.8-flash', status);
  assert.strictEqual(state.percent, 5);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.partial, false);
  assert.strictEqual(state.lapsed, true);

  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'gemini-3.8-flash' },
    ],
  };
  const warnings = checkLayout(layout, status);
  const laneWarnings = warnings.filter((w) => w.slotId === 'L1');
  assert.ok(!laneWarnings.some((w) => w.code === 'pool-unknown'));
  assert.ok(!laneWarnings.some((w) => w.code === 'pool-full'));
});

test('poolStateFor falls back to current clock when status.generatedAt is missing or unparseable', () => {
  const now = Date.now();
  const freshIso = new Date(now - 60 * 1000).toISOString();
  const oldIso = new Date(now - 15 * 60 * 1000).toISOString();

  const freshStatus = {
    providers: {
      codex: {
        stale: false,
        lastSuccessAt: freshIso,
        windows: [{ key: 'primary', utilization: 0, expired: true, resetsAt: '2026-09-07T11:00:00.000Z' }],
      },
    },
  };
  const freshState = poolStateFor('gpt-5.6-luna', freshStatus);
  assert.strictEqual(freshState.unknown, false);
  assert.strictEqual(freshState.lapsed, true);
  assert.strictEqual(freshState.percent, 0);

  const oldStatus = {
    providers: {
      codex: {
        stale: false,
        lastSuccessAt: oldIso,
        windows: [{ key: 'primary', utilization: 0, expired: true, resetsAt: '2026-09-07T11:00:00.000Z' }],
      },
    },
  };
  const oldState = poolStateFor('gpt-5.6-luna', oldStatus);
  assert.strictEqual(oldState.unknown, true);
  assert.strictEqual(oldState.lapsed, false);
  assert.strictEqual(oldState.percent, null);
  assert.match(oldState.reason, /expired/);
});

test('poolStateFor reads reset for sonnet-5 when the provider is fresh and every window is expired with no suspect flags', () => {
  const status = claudeStatus({
    sevenDay: 0,
    fiveHour: 0,
    sevenDayExpired: true,
    fiveHourExpired: true,
    generatedAt: '2026-09-07T12:00:00.000Z',
    lastSuccessAt: '2026-09-07T11:55:00.000Z',
  });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, false);
  assert.strictEqual(state.lapsed, true);
  assert.strictEqual(state.percent, 0);

  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(!warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-unknown'));
});

test('poolStateFor reads unknown, never reset, for sonnet-5 when the expired windows carry limitReached even on a fresh provider', () => {
  const status = claudeStatus({
    sevenDay: 0,
    fiveHour: 0,
    sevenDayExpired: true,
    fiveHourExpired: true,
    sevenDayLimitReached: true,
    fiveHourLimitReached: true,
    generatedAt: '2026-09-07T12:00:00.000Z',
    lastSuccessAt: '2026-09-07T11:55:00.000Z',
  });
  const state = poolStateFor('sonnet-5', status);
  assert.strictEqual(state.unknown, true);
  assert.strictEqual(state.lapsed, false);
  assert.strictEqual(state.percent, null);
  assert.match(state.reason, /is expired and its provider reports the limit reached/);

  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'gpt-6-astra', readOnly: true },
      { id: 'L1', role: 'writer', modelId: 'opus-5-5', reviewer: { modelId: 'gpt-6-sol' } },
    ],
  };
  const warnings = checkLayout(layout, status);
  assert.ok(warnings.some((warning) => warning.slotId === 'L1' && warning.code === 'pool-unknown'));
});

