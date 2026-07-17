// @ts-check
import test from 'node:test';
import assert from 'node:assert';
import {
  shouldKickstart,
  getAutoRefreshConfig,
  maybeKickstartRefresh,
  CLAUDE_REFRESH_LABEL,
} from '../collector/lib/claude-auto-refresh.js';

const MIN = 60 * 1000;

// ---------------------------------------------------------------------------
// shouldKickstart — the pure cooldown decision
// ---------------------------------------------------------------------------

test('shouldKickstart: disabled always returns false', () => {
  assert.strictEqual(
    shouldKickstart({ enabled: false, lastKickstartAt: null, now: 1_000_000, cooldownMin: 60 }),
    false
  );
  // even when a full cooldown has elapsed
  assert.strictEqual(
    shouldKickstart({ enabled: false, lastKickstartAt: 0, now: 1_000_000_000, cooldownMin: 60 }),
    false
  );
});

test('shouldKickstart: never kicked before is allowed', () => {
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: null, now: 1_000_000, cooldownMin: 60 }),
    true
  );
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: undefined, now: 1_000_000, cooldownMin: 60 }),
    true
  );
});

test('shouldKickstart: blocked while inside the cooldown window', () => {
  const last = 10_000_000;
  // 59 minutes later — still inside a 60-minute cooldown
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: last, now: last + 59 * MIN, cooldownMin: 60 }),
    false
  );
});

test('shouldKickstart: allowed exactly at and after the cooldown boundary', () => {
  const last = 10_000_000;
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: last, now: last + 60 * MIN, cooldownMin: 60 }),
    true,
    'allowed exactly at the boundary'
  );
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: last, now: last + 61 * MIN, cooldownMin: 60 }),
    true,
    'allowed after the boundary'
  );
});

test('shouldKickstart: default cooldown is 60 minutes when omitted', () => {
  const last = 10_000_000;
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: last, now: last + 59 * MIN }),
    false
  );
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: last, now: last + 60 * MIN }),
    true
  );
});

test('shouldKickstart: cooldownMin of 0 allows back-to-back attempts', () => {
  const last = 10_000_000;
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: last, now: last, cooldownMin: 0 }),
    true
  );
});

test('shouldKickstart: non-finite now returns false (safety)', () => {
  assert.strictEqual(
    shouldKickstart({ enabled: true, lastKickstartAt: null, now: NaN, cooldownMin: 60 }),
    false
  );
});

// ---------------------------------------------------------------------------
// getAutoRefreshConfig — reading config with safe defaults
// ---------------------------------------------------------------------------

test('getAutoRefreshConfig: reads the configured block', () => {
  const config = {
    providers: { claude: { autoRefresh: { enabled: true, intervalHours: 4, cooldownMin: 60 } } },
  };
  assert.deepStrictEqual(getAutoRefreshConfig(config), {
    enabled: true,
    intervalHours: 4,
    cooldownMin: 60,
  });
});

test('getAutoRefreshConfig: defaults when block is missing', () => {
  assert.deepStrictEqual(getAutoRefreshConfig({}), {
    enabled: false,
    intervalHours: 4,
    cooldownMin: 60,
  });
  assert.deepStrictEqual(getAutoRefreshConfig(null), {
    enabled: false,
    intervalHours: 4,
    cooldownMin: 60,
  });
});

test('getAutoRefreshConfig: disabled block reports enabled=false', () => {
  const config = { providers: { claude: { autoRefresh: { enabled: false } } } };
  assert.strictEqual(getAutoRefreshConfig(config).enabled, false);
});

// ---------------------------------------------------------------------------
// maybeKickstartRefresh — cooldown gating + injectable exec (no real launchctl)
// ---------------------------------------------------------------------------

function makeConfig(overrides = {}) {
  return {
    providers: {
      claude: { autoRefresh: { enabled: true, intervalHours: 4, cooldownMin: 60, ...overrides } },
    },
  };
}

test('maybeKickstartRefresh: attempts and targets the right agent when allowed', () => {
  const calls = [];
  const logs = [];
  const attempted = maybeKickstartRefresh({
    config: makeConfig(),
    lastKickstartAt: null,
    now: 1_000_000,
    uid: 501,
    log: (level, msg) => logs.push([level, msg]),
    exec: (cmd, args, cb) => {
      calls.push({ cmd, args });
      cb(null); // simulate success
    },
  });

  assert.strictEqual(attempted, true);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].cmd, 'launchctl');
  assert.deepStrictEqual(calls[0].args, ['kickstart', `gui/501/${CLAUDE_REFRESH_LABEL}`]);
});

test('maybeKickstartRefresh: does not attempt when disabled', () => {
  const calls = [];
  const attempted = maybeKickstartRefresh({
    config: makeConfig({ enabled: false }),
    lastKickstartAt: null,
    now: 1_000_000,
    uid: 501,
    log: () => {},
    exec: (cmd, args, cb) => { calls.push({ cmd, args }); cb(null); },
  });
  assert.strictEqual(attempted, false);
  assert.strictEqual(calls.length, 0);
});

test('maybeKickstartRefresh: does not attempt inside the cooldown window', () => {
  const calls = [];
  const last = 5_000_000;
  const attempted = maybeKickstartRefresh({
    config: makeConfig({ cooldownMin: 60 }),
    lastKickstartAt: last,
    now: last + 30 * MIN, // half a cooldown later
    uid: 501,
    log: () => {},
    exec: (cmd, args, cb) => { calls.push({ cmd, args }); cb(null); },
  });
  assert.strictEqual(attempted, false);
  assert.strictEqual(calls.length, 0);
});

test('maybeKickstartRefresh: a failing exec still returns attempted=true and never throws', () => {
  const logs = [];
  const attempted = maybeKickstartRefresh({
    config: makeConfig(),
    lastKickstartAt: null,
    now: 1_000_000,
    uid: 501,
    log: (level, msg) => logs.push([level, msg]),
    exec: (_cmd, _args, cb) => cb(new Error('launchctl boom')),
  });
  assert.strictEqual(attempted, true);
  assert.ok(logs.some(([lvl, msg]) => lvl === 'warn' && msg.includes('kickstart failed')));
});

test('maybeKickstartRefresh: an exec that throws synchronously is swallowed', () => {
  const logs = [];
  const attempted = maybeKickstartRefresh({
    config: makeConfig(),
    lastKickstartAt: null,
    now: 1_000_000,
    uid: 501,
    log: (level, msg) => logs.push([level, msg]),
    exec: () => { throw new Error('sync boom'); },
  });
  // Cooldown passed, so an attempt was made even though the exec blew up.
  assert.strictEqual(attempted, true);
  assert.ok(logs.some(([lvl, msg]) => lvl === 'warn' && msg.includes('threw')));
});
