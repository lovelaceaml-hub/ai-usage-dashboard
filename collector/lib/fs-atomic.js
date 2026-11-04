// @ts-check
/**
 * collector/lib/fs-atomic.js
 *
 * One shared atomic file write: write a temp file in the target's directory,
 * then rename it over the target. A reader therefore sees either the old file
 * or the new one, never a half-written file.
 *
 * The temp name is hidden (dot-prefixed) and unique per call (pid, time and a
 * random suffix), so two writers never share a temp file. On any error the
 * temp file is removed and the error is rethrown, so a failed write leaves
 * nothing behind and the caller decides how to handle it.
 *
 * The target's directory must already exist; this helper does not create it.
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * Atomically replaces `target` with `data`.
 * @param {string} target  Path of the file to write.
 * @param {string | NodeJS.ArrayBufferView} data  File content (strings are written as UTF-8).
 * @returns {void}
 * @throws Whatever the write or rename threw, after the temp file is removed.
 */
export function writeFileAtomicSync(target, data) {
  const tmp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`
  );
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // temp file was never created, or is already gone; nothing to clean up
    }
    throw err;
  }
}
