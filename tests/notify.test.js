import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb } from '../collector/lib/db.js';
import { checkResetNotifications } from '../collector/lib/notify.js';

function withDb(fn) {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'notify-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    try {
      fn(db);
    } finally {
      db.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function fireCollector() {
  const calls = [];
  const fire = (message) => calls.push(message);
  return { calls, fire };
}

const BASE_CONFIG = { notifications: { notifyOnReset: true } };

test('checkResetNotifications: arms on maxed, fires once after reset, does not refire', () => {
  withDb((db) => {
    const now0 = new Date('2026-07-17T00:00:00Z');
    const resetsAt = new Date('2026-07-17T01:00:00Z').toISOString();
    const providerStates = {
      claude: {
        windows: [
          { key: 'seven_day', label: 'Weekly', utilization: 100, resetsAt },
        ],
      },
    };
    const { calls, fire } = fireCollector();

    // Maxed: should arm, not fire.
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now0, fire });
    assert.strictEqual(calls.length, 0);

    const armed = db.prepare('SELECT * FROM reset_arm WHERE provider = ?').get('claude');
    assert.ok(armed, 'reset_arm row created');
    assert.strictEqual(armed.window_key, 'seven_day');
    assert.strictEqual(armed.armed_resets_at, resetsAt);

    // Advance past reset, utilization now low (freed).
    const now1 = new Date('2026-07-17T01:05:00Z');
    providerStates.claude.windows[0].utilization = 0;
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now1, fire });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0], "Claude's Weekly limit has reset — you're good to go.");

    const armedAfter = db.prepare('SELECT * FROM reset_arm WHERE provider = ?').get('claude');
    assert.strictEqual(armedAfter, undefined, 'reset_arm row cleared after firing');

    // Calling again must not refire.
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now1, fire });
    assert.strictEqual(calls.length, 1, 'no refire on subsequent poll');
  });
});

test('checkResetNotifications: binds to the maxed window with the latest reset', () => {
  withDb((db) => {
    const now0 = new Date('2026-07-17T00:00:00Z');
    const fiveHourReset = new Date('2026-07-17T02:00:00Z').toISOString();
    const weeklyReset = new Date('2026-07-20T00:00:00Z').toISOString();
    const providerStates = {
      claude: {
        windows: [
          { key: 'five_hour', label: '5-hour', utilization: 100, resetsAt: fiveHourReset },
          { key: 'seven_day', label: 'Weekly', utilization: 100, resetsAt: weeklyReset },
        ],
      },
    };
    const { calls, fire } = fireCollector();

    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now0, fire });
    assert.strictEqual(calls.length, 0);

    const armed = db.prepare('SELECT * FROM reset_arm WHERE provider = ?').get('claude');
    assert.strictEqual(armed.window_key, 'seven_day', 'binds to the later-resetting maxed window');

    // Advance past the 5-hour reset (5-hour now freed) but not the weekly one;
    // weekly is still maxed -> must NOT fire (armed on weekly).
    const now1 = new Date('2026-07-17T02:05:00Z');
    providerStates.claude.windows[0].utilization = 10; // 5-hour freed
    // weekly still 100, still maxed
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now1, fire });
    assert.strictEqual(calls.length, 0, 'weekly still maxed, must not fire yet');

    // Now advance past the weekly reset and free it up.
    const now2 = new Date('2026-07-20T00:05:00Z');
    providerStates.claude.windows[1].utilization = 0;
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now2, fire });
    assert.strictEqual(calls.length, 1);
    assert.match(calls[0], /Weekly/);
  });
});

test('checkResetNotifications: a maxed window with null resetsAt never arms or fires', () => {
  withDb((db) => {
    const now0 = new Date('2026-07-17T00:00:00Z');
    const providerStates = {
      claude: {
        windows: [
          { key: 'seven_day', label: 'Weekly', utilization: 100, resetsAt: null },
        ],
      },
    };
    const { calls, fire } = fireCollector();

    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now0, fire });
    assert.strictEqual(calls.length, 0);
    const armed = db.prepare('SELECT * FROM reset_arm WHERE provider = ?').get('claude');
    assert.strictEqual(armed, undefined, 'never arms without a valid resetsAt');

    // Even much later, still nothing to fire.
    const now1 = new Date('2026-07-24T00:00:00Z');
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now1, fire });
    assert.strictEqual(calls.length, 0);
  });
});

test('checkResetNotifications: notifyOnReset:false disables firing entirely', () => {
  withDb((db) => {
    const config = { notifications: { notifyOnReset: false } };
    const now0 = new Date('2026-07-17T00:00:00Z');
    const resetsAt = new Date('2026-07-17T01:00:00Z').toISOString();
    const providerStates = {
      claude: {
        windows: [
          { key: 'seven_day', label: 'Weekly', utilization: 100, resetsAt },
        ],
      },
    };
    const { calls, fire } = fireCollector();

    checkResetNotifications(db, providerStates, config, () => {}, { now: now0, fire });

    const now1 = new Date('2026-07-17T01:05:00Z');
    providerStates.claude.windows[0].utilization = 0;
    checkResetNotifications(db, providerStates, config, () => {}, { now: now1, fire });

    assert.strictEqual(calls.length, 0, 'kill-switch prevents any notification');
    const armed = db.prepare('SELECT * FROM reset_arm WHERE provider = ?').get('claude');
    assert.strictEqual(armed, undefined, 'kill-switch prevents arming too');
  });
});

test('checkResetNotifications: fires at most once across many repeated polls', () => {
  withDb((db) => {
    const resetsAt = new Date('2026-07-17T01:00:00Z').toISOString();
    const providerStates = {
      claude: {
        windows: [
          { key: 'seven_day', label: 'Weekly', utilization: 100, resetsAt },
        ],
      },
    };
    const { calls, fire } = fireCollector();

    // Several polls while still maxed.
    for (let i = 0; i < 3; i++) {
      const t = new Date(Date.parse('2026-07-17T00:00:00Z') + i * 60000);
      checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: t, fire });
    }
    assert.strictEqual(calls.length, 0);

    // Freed after reset — poll repeatedly.
    providerStates.claude.windows[0].utilization = 0;
    for (let i = 0; i < 5; i++) {
      const t = new Date(Date.parse('2026-07-17T01:05:00Z') + i * 30000);
      checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: t, fire });
    }
    assert.strictEqual(calls.length, 1, 'fires exactly once across repeated polls');
  });
});

test('checkResetNotifications: re-arms on a new period (resetsAt advances while still maxed)', () => {
  withDb((db) => {
    const now0 = new Date('2026-07-17T00:00:00Z');
    const resetsAt1 = new Date('2026-07-17T01:00:00Z').toISOString();
    const providerStates = {
      claude: {
        windows: [
          { key: 'seven_day', label: 'Weekly', utilization: 100, resetsAt: resetsAt1 },
        ],
      },
    };
    const { calls, fire } = fireCollector();
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now0, fire });

    // New period starts (resetsAt advances) but the provider is STILL maxed
    // in the new period -> should not fire (currentlyMaxedSameKey guard),
    // and should re-arm to the new resetsAt.
    const resetsAt2 = new Date('2026-07-24T01:00:00Z').toISOString();
    const now1 = new Date('2026-07-17T01:05:00Z');
    providerStates.claude.windows[0].resetsAt = resetsAt2;
    providerStates.claude.windows[0].utilization = 100;
    checkResetNotifications(db, providerStates, BASE_CONFIG, () => {}, { now: now1, fire });
    assert.strictEqual(calls.length, 0, 'still maxed in new period, must not fire');

    const armed = db.prepare('SELECT * FROM reset_arm WHERE provider = ?').get('claude');
    assert.strictEqual(armed.armed_resets_at, resetsAt2, 're-armed to the new period');
  });
});

// ---------------------------------------------------------------------------------------
// resetPingMode: "every" — ping on every rollover of every tracked window,
// regardless of utilization, with 5-hour and weekly tracked independently.
// ---------------------------------------------------------------------------------------

const EVERY_CONFIG = {
  notifications: {
    notifyOnReset: true,
    resetPingMode: 'every',
    resetPingProviders: ['claude', 'codex'],
  },
};

/** Build a provider state for Claude's two windows. */
function claudeState(fiveHourResetsAt, weeklyResetsAt, util = 20) {
  return {
    claude: {
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: util, resetsAt: fiveHourResetsAt },
        { key: 'seven_day', label: 'Weekly', utilization: util, resetsAt: weeklyResetsAt },
      ],
    },
  };
}

test('every-mode: first sighting arms silently, then fires on rollover at low utilization', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const weekly = '2026-08-05T06:00:00.000Z';

    // First poll: nothing to compare against, so no ping.
    checkResetNotifications(db, claudeState('2026-07-30T21:30:00.100Z', weekly), EVERY_CONFIG, () => {}, { fire });
    assert.deepEqual(calls, []);

    // 5-hour window rolls over (utilization is only 20% — still pings).
    checkResetNotifications(db, claudeState('2026-07-31T02:30:00.900Z', weekly), EVERY_CONFIG, () => {}, { fire });
    assert.deepEqual(calls, ["Claude's 5-hour limit has reset — you're good to go."]);
  });
});

test('every-mode: sub-second jitter in resets_at is not a rollover', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const weekly = '2026-08-05T06:00:00.000Z';

    // These are real observed values: the reported instant wobbles either side
    // of the minute boundary on every poll.
    checkResetNotifications(db, claudeState('2026-07-30T21:30:00.865986Z', weekly), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, claudeState('2026-07-30T21:30:00.121346Z', weekly), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, claudeState('2026-07-30T21:29:59.385640Z', weekly), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, claudeState('2026-07-30T21:30:00.744379Z', weekly), EVERY_CONFIG, () => {}, { fire });

    assert.deepEqual(calls, []);
  });
});

test('every-mode: a rolling unused Codex window is not a reset', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const state = (resetsAt) => ({
      codex: {
        windows: [{
          key: 'spark',
          label: 'Weekly GPT-5.3 Codex Spark',
          utilization: 0,
          resetsAt,
          windowMinutes: 10080,
        }],
      },
    });

    // The WHAM endpoint can describe an unused allowance as "resets in seven
    // days". Each poll therefore advances the reported timestamp by its poll
    // interval even though the quota did not roll over.
    checkResetNotifications(db, state('2026-08-17T16:00:00Z'), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, state('2026-08-17T16:15:00Z'), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, state('2026-08-17T16:30:00Z'), EVERY_CONFIG, () => {}, { fire });

    assert.deepEqual(calls, []);
    const armed = db.prepare(
      'SELECT armed_resets_at FROM reset_arm_window WHERE provider = ? AND window_key = ?'
    ).get('codex', 'spark');
    assert.equal(armed.armed_resets_at, '2026-08-17T16:30:00Z', 'moving timestamp is re-based');
  });
});

test('every-mode: 5-hour and weekly are tracked independently and both can fire', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();

    checkResetNotifications(db, claudeState('2026-07-30T21:30:00Z', '2026-07-29T06:00:00Z'), EVERY_CONFIG, () => {}, { fire });
    assert.deepEqual(calls, []);

    // Both windows roll over in the same poll — the old one-row-per-provider
    // table could only ever have reported one of these.
    checkResetNotifications(db, claudeState('2026-07-31T02:30:00Z', '2026-08-05T06:00:00Z'), EVERY_CONFIG, () => {}, { fire });
    assert.deepEqual(calls, [
      "Claude's 5-hour limit has reset — you're good to go.",
      "Claude's Weekly limit has reset — you're good to go.",
    ]);
  });
});

test('every-mode: fires once per rollover, not once per poll', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const weekly = '2026-08-05T06:00:00Z';

    checkResetNotifications(db, claudeState('2026-07-30T21:30:00Z', weekly), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, claudeState('2026-07-31T02:30:00Z', weekly), EVERY_CONFIG, () => {}, { fire });
    for (let i = 0; i < 10; i++) {
      checkResetNotifications(db, claudeState('2026-07-31T02:30:00Z', weekly), EVERY_CONFIG, () => {}, { fire });
    }

    assert.equal(calls.length, 1);
  });
});

test('every-mode: codex weekly rollover pings; untracked providers stay silent', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const state = (resetsAt) => ({
      codex: { windows: [{ key: 'primary', label: 'Weekly', utilization: 100, resetsAt }] },
      antigravity: {
        windows: [{ key: 'gemini_bucket', label: 'Gemini models', utilization: 5, resetsAt: '2026-07-30T03:50:00Z' }],
      },
    });

    checkResetNotifications(db, state('2026-07-29T05:24:52Z'), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, state('2026-08-05T05:24:53Z'), EVERY_CONFIG, () => {}, { fire });

    assert.deepEqual(calls, ["Codex's Weekly limit has reset — you're good to go."]);
  });
});

test('every-mode: a boundary moving backwards is never reported as a reset', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const weekly = '2026-08-05T06:00:00Z';

    checkResetNotifications(db, claudeState('2026-07-31T02:30:00Z', weekly), EVERY_CONFIG, () => {}, { fire });
    checkResetNotifications(db, claudeState('2026-07-30T21:30:00Z', weekly), EVERY_CONFIG, () => {}, { fire });

    assert.deepEqual(calls, []);
  });
});

test('every-mode: notifyOnReset:false and enabled:false both still silence it', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const off = { notifications: { ...EVERY_CONFIG.notifications, notifyOnReset: false } };
    const master = { notifications: { ...EVERY_CONFIG.notifications, enabled: false } };

    for (const cfg of [off, master]) {
      checkResetNotifications(db, claudeState('2026-07-30T21:30:00Z', '2026-07-29T06:00:00Z'), cfg, () => {}, { fire });
      checkResetNotifications(db, claudeState('2026-07-31T02:30:00Z', '2026-08-05T06:00:00Z'), cfg, () => {}, { fire });
    }

    assert.deepEqual(calls, []);
  });
});
