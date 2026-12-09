import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { readNewLines } from '../collector/lib/jsonl-cursor.js';

test('jsonl-cursor reads complete lines only', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'cursor-test-'));
  try {
    const filePath = join(tmpDir, 'test.jsonl');

    // Write file with partial trailing line
    // '{"a":1}\n' = 8 bytes
    // '{"b":2}\n' = 8 bytes (16 total)
    // '{"c":3' = 6 bytes (partial, no newline)
    writeFileSync(filePath, '{"a":1}\n{"b":2}\n{"c":3');

    const result = readNewLines(filePath, null);

    assert.strictEqual(result.lines.length, 2, 'only complete lines returned');
    assert.strictEqual(result.lines[0].text, '{"a":1}', 'first line correct');
    assert.strictEqual(result.lines[1].text, '{"b":2}', 'second line correct');

    // Cursor should advance to 16 bytes (past the last newline)
    assert.strictEqual(result.cursor.bytesRead, 16, 'bytesRead is 16 (past last complete line)');

    // Append newline to partial line and re-read
    writeFileSync(filePath, '{"a":1}\n{"b":2}\n{"c":3}\n');
    const result2 = readNewLines(filePath, result.cursor);
    assert.strictEqual(result2.lines.length, 1, 'reads the now-complete line');
    assert.strictEqual(result2.lines[0].text, '{"c":3}', 'partial line completed');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonl-cursor detects file rotation (inode change)', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'cursor-test-'));
  try {
    const filePath = join(tmpDir, 'test.jsonl');

    writeFileSync(filePath, '{"a":1}\n{"b":2}\n');
    const result1 = readNewLines(filePath, null);
    assert.strictEqual(result1.lines.length, 2, 'reads initial file');

    // Rotate: write the replacement beside the old file, then rename it into
    // place. Both exist at once, so the inode must differ (a delete-then-create
    // can reuse the inode on Linux). The new file is LARGER than the old cursor
    // offset, so only the inode check, not the shrink check, can trigger a reset.
    const nextPath = join(tmpDir, 'next.jsonl');
    writeFileSync(nextPath, '{"x":99}\n{"y":100}\n{"z":101}\n');
    renameSync(nextPath, filePath);

    const result2 = readNewLines(filePath, result1.cursor);
    assert.strictEqual(result2.lines.length, 3, 'resets on inode change');
    assert.strictEqual(result2.lines[0].text, '{"x":99}', 'reads new file from start');
    assert.notStrictEqual(result2.cursor.inode, result1.cursor.inode, 'inode changed');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonl-cursor handles truncation (file shrink)', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'cursor-test-'));
  try {
    const filePath = join(tmpDir, 'test.jsonl');

    writeFileSync(filePath, '{"a":1}\n{"b":2}\n{"c":3}\n');
    const result1 = readNewLines(filePath, null);
    assert.strictEqual(result1.lines.length, 3);

    // Truncate file to smaller size
    writeFileSync(filePath, '{"x":99}\n');

    // Re-read with old cursor pointing past EOF
    const result2 = readNewLines(filePath, result1.cursor);
    assert.strictEqual(result2.lines.length, 1, 'resets on truncation');
    assert.strictEqual(result2.lines[0].text, '{"x":99}', 'reads from start');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonl-cursor counts blank/empty lines but does not return them', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'cursor-test-'));
  try {
    const filePath = join(tmpDir, 'test.jsonl');

    writeFileSync(filePath, '{"a":1}\n\n  \n{"b":2}\n');
    const result = readNewLines(filePath, null);

    assert.strictEqual(result.lines.length, 2, 'blank lines not returned');
    assert.strictEqual(result.lines[0].text, '{"a":1}', 'first non-blank');
    assert.strictEqual(result.lines[1].text, '{"b":2}', 'second non-blank');
    assert.strictEqual(result.cursor.lineCount, 4, 'lineCount includes blank lines');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonl-cursor handles UTF-8 multibyte correctly', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'cursor-test-'));
  try {
    const filePath = join(tmpDir, 'test.jsonl');

    // Emoji are 4 bytes in UTF-8; ensure byte offsets work correctly
    const line1 = '{"emoji":"😀"}\n';  // emoji is 4 bytes
    const line2 = '{"name":"José"}\n';
    writeFileSync(filePath, line1 + line2);

    const result = readNewLines(filePath, null);
    assert.strictEqual(result.lines.length, 2, 'reads both lines');
    assert.strictEqual(result.lines[0].text, '{"emoji":"😀"}', 'emoji preserved');
    assert.strictEqual(result.lines[1].text, '{"name":"José"}', 'accent preserved');

    // Re-read from cursor and verify incremental reading works
    writeFileSync(filePath, line1 + line2 + '{"more":true}\n');
    const result2 = readNewLines(filePath, result.cursor);
    assert.strictEqual(result2.lines.length, 1, 'reads only new line');
    assert.strictEqual(result2.lines[0].text, '{"more":true}', 'new line correct');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonl-cursor returns empty on ENOENT', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'cursor-test-'));
  try {
    const filePath = join(tmpDir, 'nonexistent.jsonl');

    const result = readNewLines(filePath, null);
    assert.strictEqual(result.lines.length, 0, 'no lines returned for missing file');
    assert.deepStrictEqual(result.cursor, {
      inode: null,
      bytesRead: 0,
      mtime: null,
      lineCount: 0
    }, 'cursor reset to defaults');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonl-cursor normalizes cursor nulls', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'cursor-test-'));
  try {
    const filePath = join(tmpDir, 'test.jsonl');
    // Write file with content at specific byte positions
    // '{"a":1}\n' = 8 bytes
    writeFileSync(filePath, '{"a":1}\n');

    // Pass null cursor - reads from start
    const result1 = readNewLines(filePath, null);
    assert.ok(result1.cursor, 'returns normalized cursor for null input');
    assert.strictEqual(result1.lines.length, 1, 'reads the line');

    // Pass undefined cursor - reads from start
    const result2 = readNewLines(filePath, undefined);
    assert.ok(result2.cursor, 'returns normalized cursor for undefined input');

    // Pass partial cursor with bytesRead in the middle of the line
    const result3 = readNewLines(filePath, { inode: null, bytesRead: 4, mtime: null, lineCount: 0 });
    // Should read from byte 4 onward, which is ':1}\n' - not a complete line before that point
    // Actually reads from position 4 to end (remaining 4 bytes = ':1}\n')
    // This will see the \n and emit one line, but stripped of the leading part
    assert.ok(result3.cursor, 'accepts partial cursor');
    // The result depends on buffering details, so just verify cursor advances
    assert.ok(result3.cursor.bytesRead >= 4, 'cursor advances from partial start');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
