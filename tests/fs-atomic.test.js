import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from '../collector/lib/fs-atomic.js';

function withTmpDir(fn) {
  const dir = mkdtempSync(join(os.tmpdir(), 'fs-atomic-test-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('writeFileAtomicSync writes the content to a new file', () => {
  withTmpDir((dir) => {
    const target = join(dir, 'out.json');
    writeFileAtomicSync(target, '{"a":1}');
    assert.strictEqual(readFileSync(target, 'utf8'), '{"a":1}');
  });
});

test('writeFileAtomicSync replaces an existing file', () => {
  withTmpDir((dir) => {
    const target = join(dir, 'out.json');
    writeFileSync(target, 'old content that is longer than the new one');
    writeFileAtomicSync(target, 'new');
    assert.strictEqual(readFileSync(target, 'utf8'), 'new');
  });
});

test('writeFileAtomicSync leaves no temp file behind on success', () => {
  withTmpDir((dir) => {
    const target = join(dir, 'status.json');
    writeFileAtomicSync(target, 'one');
    writeFileAtomicSync(target, 'two');
    assert.deepStrictEqual(readdirSync(dir), ['status.json']);
  });
});

test('writeFileAtomicSync removes the temp file and throws when the rename fails', () => {
  withTmpDir((dir) => {
    // The target is an existing non-empty directory, so renaming a file over it fails.
    const target = join(dir, 'blocked');
    mkdirSync(target);
    writeFileSync(join(target, 'keep.txt'), 'x');

    assert.throws(() => writeFileAtomicSync(target, 'data'), (err) => {
      assert.ok(err && typeof err === 'object' && 'code' in err, 'rethrows the filesystem error');
      return true;
    });

    assert.deepStrictEqual(readdirSync(dir), ['blocked'], 'no temp file left in the target directory');
    assert.deepStrictEqual(readdirSync(target), ['keep.txt'], 'existing target untouched');
  });
});

test('writeFileAtomicSync throws when the directory does not exist and creates nothing', () => {
  withTmpDir((dir) => {
    const target = join(dir, 'missing', 'out.json');
    assert.throws(() => writeFileAtomicSync(target, 'data'), { code: 'ENOENT' });
    assert.deepStrictEqual(readdirSync(dir), []);
  });
});

test('sweepStaleTempFiles removes only old files with our temp names', async () => {
  const { sweepStaleTempFiles } = await import('../collector/lib/fs-atomic.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-'));
  try {
    const stale = ['.status.json.123-1700000000000-abc123.tmp', '.subscription-prices-1-1700000000000-x9.tmp', '.claude-ratelimits.json.tmp-141-1789681175945'];
    const keep = ['status.json', 'usage.db', '.hidden-note', 'report.tmp', '.status.json.tmp-note', '.status.json.tmp'];
    for (const name of [...stale, ...keep]) fs.writeFileSync(path.join(dir, name), 'x');
    fs.mkdirSync(path.join(dir, '.dir.1-2-a.tmp'));
    const fresh = '.notify-queue.json.9-1800000000000-new.tmp';
    fs.writeFileSync(path.join(dir, fresh), 'x');
    const now = Date.now();
    const old = new Date(now - 2 * 60 * 60 * 1000);
    for (const name of [...stale, ...keep]) fs.utimesSync(path.join(dir, name), old, old);
    fs.utimesSync(path.join(dir, '.dir.1-2-a.tmp'), old, old);

    assert.deepStrictEqual(sweepStaleTempFiles(dir, { now }).sort(), [...stale].sort());
    const left = fs.readdirSync(dir).sort();
    assert.deepStrictEqual(left, [...keep, fresh, '.dir.1-2-a.tmp'].sort(), 'non-matching names, fresh temps and folders stay');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sweepStaleTempFiles never throws on a missing folder', async () => {
  const { sweepStaleTempFiles } = await import('../collector/lib/fs-atomic.js');
  assert.deepStrictEqual(sweepStaleTempFiles('/nonexistent/folder/for/sweep'), []);
});
