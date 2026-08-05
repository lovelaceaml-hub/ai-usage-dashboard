import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb } from '../collector/lib/db.js';
import { checkResetNotifications } from '../collector/lib/notify.js';

/**
 * Surprise-refill detection: a quota top-up that leaves the window's reset
 * boundary alone. checkEveryWindowResets is blind to these — it only ever
 * compares reset instants.
 */
function withDb(fn) {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'notify-refill-'));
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
  return { calls, fire: (message) => calls.push(message) };
}

const CONFIG = {
  notifications: {
    notifyOnReset: true,
    resetPingMode: 'every',
    resetPingProviders: ['claude', 'codex'],
  },
};

// A refill only counts while the window is still running, so "now" has to sit
// before BOUNDARY. Pin it: left to the real clock these tests passed until
// 2026-08-05 05:24 and silently failed forever after.
const NOW = new Date('2026-08-05T00:00:00.000Z');
const BOUNDARY = '2026-08-05T05:24:52.000Z';

/** One poll of a single Codex weekly window. */
function poll(db, { utilization, resetsAt = BOUNDARY, fire }) {
  const providerStates = {
    codex: { windows: [{ key: 'primary', label: 'Weekly', utilization, resetsAt }] },
  };
  checkResetNotifications(db, providerStates, CONFIG, () => {}, { now: NOW, fire });
}

test('refill: a top-up with an unchanged boundary fires exactly once', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();

    poll(db, { utilization: 78, fire });          // first sighting: arms, silent
    assert.strictEqual(calls.length, 0, 'first sighting never pings');

    poll(db, { utilization: 0, fire });           // the gift
    assert.deepStrictEqual(calls, ["Codex's Weekly limit was topped up early — you're good to go."]);

    poll(db, { utilization: 0, fire });           // still low, already announced
    poll(db, { utilization: 3, fire });
    assert.strictEqual(calls.length, 1, 'does not re-announce while usage stays low');
  });
});

test('refill: an ordinary rollover pings once as a reset, not twice', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const advanced = '2026-08-12T05:24:52.000Z';

    poll(db, { utilization: 100, fire });
    assert.strictEqual(calls.length, 0);

    // Usage drops AND the boundary moves — the signature of a real rollover.
    poll(db, { utilization: 0, resetsAt: advanced, fire });

    assert.deepStrictEqual(calls, ["Codex's Weekly limit has reset — you're good to go."],
      'the rollover wording, exactly once');
  });
});

test('refill: a slow decline is not a top-up', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    for (const utilization of [60, 40, 20, 3]) poll(db, { utilization, fire });
    assert.strictEqual(calls.length, 0, 'no single poll crosses the cliff');
  });
});

test('refill: a drop that stops above dropTo is not a top-up', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    poll(db, { utilization: 90, fire });
    poll(db, { utilization: 40, fire }); // big, but nowhere near empty
    assert.strictEqual(calls.length, 0);
  });
});

test('refill: sub-second boundary jitter still counts as the same window', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    poll(db, { utilization: 78, resetsAt: '2026-08-05T05:24:52.000Z', fire });
    poll(db, { utilization: 0, resetsAt: '2026-08-05T05:24:53.000Z', fire });
    assert.strictEqual(calls.length, 1, 'one second of jitter is not a new window');
  });
});

test('refill: stays quiet when the boundary is unknown on either side', () => {
  // A provider switching data sources (Claude oauth -> statusline) can drop the
  // reset time entirely. That is not evidence of a gift.
  withDb((db) => {
    const { calls, fire } = fireCollector();
    poll(db, { utilization: 78, resetsAt: null, fire });
    poll(db, { utilization: 0, resetsAt: null, fire });
    assert.strictEqual(calls.length, 0, 'unknown boundary is never a steady boundary');
  });

  withDb((db) => {
    const { calls, fire } = fireCollector();
    poll(db, { utilization: 78, resetsAt: BOUNDARY, fire });
    poll(db, { utilization: 0, resetsAt: null, fire });
    assert.strictEqual(calls.length, 0, 'boundary vanishing is not a gift');
  });
});

test('refill: a rollover whose provider is still reporting the old boundary is not a gift', () => {
  // Usage falls to nothing and the boundary looks steady — but it has already
  // passed. That is a window that rolled over before the provider published
  // the new reset time, not a top-up. Pinging here would use the wrong words
  // and duplicate the rollover ping that lands a poll later.
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const past = '2026-07-17T01:00:00.000Z';
    const now = new Date('2026-07-17T01:05:00.000Z');
    const states = (utilization) => ({
      codex: { windows: [{ key: 'primary', label: 'Weekly', utilization, resetsAt: past }] },
    });

    checkResetNotifications(db, states(100), CONFIG, () => {}, { now: new Date('2026-07-17T00:00:00Z'), fire });
    checkResetNotifications(db, states(0), CONFIG, () => {}, { now, fire });

    assert.ok(!calls.some((c) => /topped up early/.test(c)), `no gift ping, got: ${JSON.stringify(calls)}`);
  });
});

test('refill: thresholds are configurable', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const config = {
      notifications: {
        ...CONFIG.notifications,
        surpriseRefill: { enabled: true, dropFrom: 20, dropTo: 15 },
      },
    };
    const states = (utilization) => ({
      codex: { windows: [{ key: 'primary', label: 'Weekly', utilization, resetsAt: BOUNDARY }] },
    });
    checkResetNotifications(db, states(25), config, () => {}, { now: NOW, fire });
    checkResetNotifications(db, states(14), config, () => {}, { now: NOW, fire });
    assert.strictEqual(calls.length, 1, '25 -> 14 clears the widened thresholds');
  });
});

test('refill: surpriseRefill.enabled:false silences it without touching rollovers', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const config = {
      notifications: { ...CONFIG.notifications, surpriseRefill: { enabled: false } },
    };
    const states = (utilization, resetsAt) => ({
      codex: { windows: [{ key: 'primary', label: 'Weekly', utilization, resetsAt }] },
    });

    checkResetNotifications(db, states(78, BOUNDARY), config, () => {}, { now: NOW, fire });
    checkResetNotifications(db, states(0, BOUNDARY), config, () => {}, { now: NOW, fire });
    assert.strictEqual(calls.length, 0, 'no refill ping');

    // A genuine rollover still pings.
    checkResetNotifications(db, states(0, '2026-08-12T05:24:52.000Z'), config, () => {}, { now: NOW, fire });
    assert.strictEqual(calls.length, 1);
    assert.match(calls[0], /has reset/);
  });
});

test('refill: untracked providers are ignored', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const states = (utilization) => ({
      antigravity: { windows: [{ key: 'gemini_bucket', label: 'Gemini models', utilization, resetsAt: BOUNDARY }] },
    });
    checkResetNotifications(db, states(78), CONFIG, () => {}, { now: NOW, fire });
    checkResetNotifications(db, states(0), CONFIG, () => {}, { now: NOW, fire });
    assert.strictEqual(calls.length, 0);
  });
});

test('refill: each window is tracked independently', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const states = (fiveHour, weekly) => ({
      claude: {
        windows: [
          { key: 'five_hour', label: '5-hour', utilization: fiveHour, resetsAt: BOUNDARY },
          { key: 'seven_day', label: 'Weekly', utilization: weekly, resetsAt: BOUNDARY },
        ],
      },
    });
    checkResetNotifications(db, states(80, 80), CONFIG, () => {}, { now: NOW, fire });
    checkResetNotifications(db, states(0, 80), CONFIG, () => {}, { now: NOW, fire });

    assert.deepStrictEqual(calls, ["Claude's 5-hour limit was topped up early — you're good to go."],
      'only the window that actually moved');
  });
});

test('refill: notifyOnReset:false and enabled:false both silence it', () => {
  for (const notifications of [
    { notifyOnReset: false, resetPingMode: 'every' },
    { enabled: false, notifyOnReset: true, resetPingMode: 'every' },
  ]) {
    withDb((db) => {
      const { calls, fire } = fireCollector();
      const states = (utilization) => ({
        codex: { windows: [{ key: 'primary', label: 'Weekly', utilization, resetsAt: BOUNDARY }] },
      });
      checkResetNotifications(db, states(78), { notifications }, () => {}, { now: NOW, fire });
      checkResetNotifications(db, states(0), { notifications }, () => {}, { now: NOW, fire });
      assert.strictEqual(calls.length, 0, JSON.stringify(notifications));
    });
  }
});
