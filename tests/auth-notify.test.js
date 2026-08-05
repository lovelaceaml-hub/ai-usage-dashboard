// Covers the alert that speaks up when a provider's sign-in dies. The bug it
// guards against is silence: before this existed, a dead Claude OAuth session
// showed up only as blank numbers in the menu bar.
import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb } from '../collector/lib/db.js';
import { checkAuthNotifications } from '../collector/lib/notify.js';

function withDb(fn) {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'auth-notify-test-'));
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

const log = () => {};
const CONFIG = { notifications: { notifyOnAuthFailure: true, authAlertCooldownHours: 6 } };

function failedState(lastSuccessAt = '2026-08-04T01:40:01.836Z') {
  return { claude: { meta: { authFailed: true }, lastSuccessAt } };
}

test('fires once when the sign-in dies, then stays quiet inside the cooldown', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const t0 = new Date('2026-08-04T02:00:00Z');

    checkAuthNotifications(db, failedState(), CONFIG, log, { now: t0, fire });
    assert.equal(calls.length, 1);
    assert.match(calls[0], /Claude sign-in expired/);
    assert.match(calls[0], /\/login/);

    // Five hours later, still inside the 6-hour cooldown: no second ping.
    const t1 = new Date('2026-08-04T07:00:00Z');
    checkAuthNotifications(db, failedState(), CONFIG, log, { now: t1, fire });
    assert.equal(calls.length, 1);
  });
});

test('nags again once the cooldown has passed and the outage is still on', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    checkAuthNotifications(db, failedState(), CONFIG, log, {
      now: new Date('2026-08-04T02:00:00Z'),
      fire,
    });
    checkAuthNotifications(db, failedState(), CONFIG, log, {
      now: new Date('2026-08-04T09:00:00Z'),
      fire,
    });
    assert.equal(calls.length, 2);
  });
});

test('a healthy provider fires nothing and re-arms for the next outage', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    checkAuthNotifications(db, failedState(), CONFIG, log, {
      now: new Date('2026-08-04T02:00:00Z'),
      fire,
    });
    assert.equal(calls.length, 1);

    // Anthony signs in: nothing fires, and the armed row is cleared.
    checkAuthNotifications(
      db,
      { claude: { meta: { authFailed: false }, lastSuccessAt: '2026-08-04T10:00:00Z' } },
      CONFIG,
      log,
      { now: new Date('2026-08-04T10:00:00Z'), fire }
    );
    assert.equal(calls.length, 1);

    // A brand-new outage announces itself immediately, cooldown or not.
    checkAuthNotifications(db, failedState('2026-08-04T10:00:00Z'), CONFIG, log, {
      now: new Date('2026-08-04T11:00:00Z'),
      fire,
    });
    assert.equal(calls.length, 2);
  });
});

test('a different outage re-fires inside the cooldown', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    checkAuthNotifications(db, failedState('2026-08-04T01:00:00Z'), CONFIG, log, {
      now: new Date('2026-08-04T02:00:00Z'),
      fire,
    });
    checkAuthNotifications(db, failedState('2026-08-04T03:00:00Z'), CONFIG, log, {
      now: new Date('2026-08-04T04:00:00Z'),
      fire,
    });
    assert.equal(calls.length, 2);
  });
});

test('notifyOnAuthFailure=false and notifications.enabled=false both silence it', () => {
  withDb((db) => {
    const { calls, fire } = fireCollector();
    const now = new Date('2026-08-04T02:00:00Z');
    checkAuthNotifications(db, failedState(), { notifications: { notifyOnAuthFailure: false } }, log, { now, fire });
    checkAuthNotifications(db, failedState(), { notifications: { enabled: false } }, log, { now, fire });
    assert.equal(calls.length, 0);
  });
});
