import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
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
