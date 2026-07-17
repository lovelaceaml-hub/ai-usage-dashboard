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
