import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb } from '../collector/lib/db.js';
import { checkResetNotifications } from '../collector/lib/notify.js';

/**
 * These go through the real fireNotification (no `fire` override), so what is
 * being tested is the actual delivery chain: popup -> banner queue -> osascript.
 * The "popup helper" is a stub script that records the argv it was handed.
 */
function withHarness(fn) {
  const dir = mkdtempSync(join(os.tmpdir(), 'notify-popup-'));
  try {
    const db = openDb(join(dir, 'test.db'));
    const argvFile = join(dir, 'argv.txt');

    /** Writes one argument per line so quoting problems would be visible. */
    const stub = (exitCode) => {
      const path = join(dir, `stub-${exitCode}.sh`);
      writeFileSync(path, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${argvFile}"\nexit ${exitCode}\n`);
      chmodSync(path, 0o755);
      return path;
    };

    const recordedArgv = () => (existsSync(argvFile)
      ? readFileSync(argvFile, 'utf8').split('\n').slice(0, -1)
      : null);

    const bannerQueue = () => {
      const f = join(dir, 'notify-queue.json');
      return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
    };

    try {
      fn({ db, dir, stub, recordedArgv, bannerQueue });
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A Claude 5-hour window that has just rolled over. */
function rollover(db, config, log = () => {}) {
  const armed = '2026-07-17T01:00:00.000Z';
  const advanced = '2026-07-17T06:00:00.000Z';
  const states = (resetsAt) => ({
    claude: { windows: [{ key: 'five_hour', label: '5-hour', utilization: 12, resetsAt }] },
  });
  // First sighting arms silently; the second poll is the rollover.
  checkResetNotifications(db, states(armed), config, log, {});
  checkResetNotifications(db, states(advanced), config, log, {});
}

function popupConfig(dir, command, extra = {}) {
  return {
    dataDir: dir,
    notifications: {
      notifyOnReset: true,
      resetPingMode: 'every',
      resetPingProviders: ['claude', 'codex'],
      delivery: 'popup',
      popup: { command, button: 'Open dashboard', url: 'http://127.0.0.1:8990', ...extra },
      surpriseRefill: { enabled: false },
    },
  };
}

test('popup delivery hands the helper a title, a body and the button, as separate argv', () => {
  withHarness(({ db, dir, stub, recordedArgv, bannerQueue }) => {
    rollover(db, popupConfig(dir, stub(0)));

    assert.deepStrictEqual(recordedArgv(), [
      '--title', "Claude's 5-hour limit has reset",
      '--message', "You're good to go.",
      '--source', 'ai-usage',
      '--button', 'Open dashboard',
      '--url', 'http://127.0.0.1:8990',
    ]);
    assert.strictEqual(bannerQueue(), null, 'a delivered popup does not also fire a banner');
  });
});

test('popup delivery omits the button when none is configured', () => {
  withHarness(({ db, dir, stub, recordedArgv }) => {
    const config = popupConfig(dir, stub(0));
    delete config.notifications.popup.button;
    delete config.notifications.popup.url;
    rollover(db, config);

    const argv = recordedArgv();
    assert.ok(!argv.includes('--button'), 'no --button');
    assert.ok(!argv.includes('--url'), 'no --url');
  });
});

test('a --url with no button label is never passed on its own', () => {
  // The helper rejects that combination, so building it would turn a reset
  // ping into a usage error.
  withHarness(({ db, dir, stub, recordedArgv }) => {
    const config = popupConfig(dir, stub(0));
    delete config.notifications.popup.button;
    rollover(db, config);
    assert.ok(!recordedArgv().includes('--url'), 'url dropped along with its label');
  });
});

test('a failing popup helper falls back to the banner queue rather than dropping the ping', () => {
  withHarness(({ db, dir, stub, bannerQueue }) => {
    const warnings = [];
    rollover(db, popupConfig(dir, stub(1)), (level, msg) => {
      if (level === 'warn') warnings.push(msg);
    });

    const queue = bannerQueue();
    assert.ok(queue, 'banner queue written');
    assert.strictEqual(queue.pending.length, 1);
    assert.match(queue.pending[0].body, /5-hour limit has reset/);
    assert.ok(warnings.some((w) => /popup failed/.test(w)), 'the failure is logged');
  });
});

test('a missing popup helper falls back to the banner queue', () => {
  withHarness(({ db, dir, bannerQueue }) => {
    rollover(db, popupConfig(dir, join(dir, 'does-not-exist')));
    const queue = bannerQueue();
    assert.ok(queue, 'banner queue written');
    assert.strictEqual(queue.pending.length, 1);
  });
});

test('exit 3 (queued, app not installed) is treated as delivered, not as a failure', () => {
  // The alert is already on disk waiting for the app; a banner too would be a
  // duplicate of the same news.
  withHarness(({ db, dir, stub, bannerQueue }) => {
    const warnings = [];
    rollover(db, popupConfig(dir, stub(3)), (level, msg) => {
      if (level === 'warn') warnings.push(msg);
    });

    assert.strictEqual(bannerQueue(), null, 'no duplicate banner');
    assert.ok(warnings.some((w) => /not installed/.test(w)), 'still says so in the log');
  });
});

test("delivery:'app' does not invoke the popup helper at all", () => {
  withHarness(({ db, dir, stub, recordedArgv, bannerQueue }) => {
    const config = popupConfig(dir, stub(0));
    config.notifications.delivery = 'app';
    rollover(db, config);

    assert.strictEqual(recordedArgv(), null, 'helper never ran');
    assert.strictEqual(bannerQueue().pending.length, 1, 'banner fired instead');
  });
});
