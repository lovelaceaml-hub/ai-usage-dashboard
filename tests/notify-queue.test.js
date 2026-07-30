import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { enqueueNotification, queuePathFor } from '../collector/lib/notify-queue.js';

/** Run fn with a throwaway dataDir, and a config pointing at it. */
function withDataDir(fn) {
  const dir = mkdtempSync(join(os.tmpdir(), 'notify-queue-test-'));
  try {
    fn({ dataDir: dir }, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const readQueue = (config) => JSON.parse(readFileSync(queuePathFor(config), 'utf8'));

test('queuePathFor: absolute dataDir is used as-is, relative resolves under the project', () => {
  assert.equal(queuePathFor({ dataDir: '/tmp/somewhere' }), '/tmp/somewhere/notify-queue.json');
  const relative = queuePathFor({ dataDir: 'data' });
  assert.ok(relative.endsWith('/data/notify-queue.json'));
  assert.ok(relative.startsWith('/'), 'must be absolute');
});

test('enqueueNotification: writes an entry the app can read, with ids increasing', () => {
  withDataDir((config) => {
    assert.equal(enqueueNotification('first', () => {}, config), true);
    assert.equal(enqueueNotification('second', () => {}, config), true);

    const queue = readQueue(config);
    assert.equal(queue.pending.length, 2);
    assert.deepEqual(queue.pending.map((e) => e.id), [1, 2]);
    assert.deepEqual(queue.pending.map((e) => e.body), ['first', 'second']);
    assert.equal(queue.nextId, 3);
    // The title is what macOS shows as the notification's heading.
    assert.ok(queue.pending.every((e) => e.title === 'AI Usage'));
    assert.ok(queue.pending.every((e) => !Number.isNaN(Date.parse(e.createdAt))));
  });
});

test('enqueueNotification: ids keep climbing once old entries are trimmed', () => {
  withDataDir((config) => {
    for (let i = 0; i < 30; i++) enqueueNotification(`msg ${i}`, () => {}, config);

    const queue = readQueue(config);
    assert.equal(queue.pending.length, 25, 'file is capped');
    // Ids must never restart: the app skips anything <= the last id it posted,
    // so a reused id would be silently swallowed.
    assert.equal(queue.pending[0].id, 6);
    assert.equal(queue.pending.at(-1).id, 30);
    assert.equal(queue.nextId, 31);
  });
});

test('enqueueNotification: a corrupt queue file is replaced, not fatal', () => {
  withDataDir((config) => {
    writeFileSync(queuePathFor(config), 'not json at all');
    assert.equal(enqueueNotification('after corruption', () => {}, config), true);

    const queue = readQueue(config);
    assert.deepEqual(queue.pending.map((e) => e.body), ['after corruption']);
  });
});

test('enqueueNotification: returns false and warns when the queue cannot be written', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'notify-queue-test-'));
  try {
    // A directory where the queue file should be makes every write fail.
    mkdirSync(join(dir, 'notify-queue.json'));
    const warnings = [];
    const result = enqueueNotification('doomed', (level, msg) => warnings.push([level, msg]), {
      dataDir: dir,
    });

    assert.equal(result, false, 'caller must be able to fall back to osascript');
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0][0], 'warn');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
