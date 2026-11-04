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

/** Temp names this project's writers use in data/ and nothing else. */
const TEMP_NAME_PATTERNS = [
  /^\..+\.\d+-\d+-[a-z0-9]+\.tmp$/, // writeFileAtomicSync above
  /^\.subscription-prices-\d+-\d+-[a-z0-9]+\.tmp$/, // collector/results/prices.js
  /^\.claude-ratelimits\.json\.tmp-\d+-\d+$/, // scripts/claude-statusline.js
];

/** Old enough that no writer can still be between its write and its rename. */
const STALE_TEMP_AGE_MS = 60 * 60 * 1000;

/**
 * Removes temp files stranded in `dir` by a crash between write and rename. Only
 * regular files directly in `dir` whose names match a known temp pattern and
 * that are over an hour old; anything else is left alone. Never throws: a
 * cleanup problem must not stop the collector from starting.
 * @param {string} dir
 * @param {{ now?: number, maxAgeMs?: number }} [options]
 * @returns {string[]} the names removed
 */
export function sweepStaleTempFiles(dir, { now = Date.now(), maxAgeMs = STALE_TEMP_AGE_MS } = {}) {
  /** @type {string[]} */
  const removed = [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!TEMP_NAME_PATTERNS.some((re) => re.test(name))) continue;
    const full = path.join(dir, name);
    try {
      const stat = fs.lstatSync(full);
      if (!stat.isFile() || now - stat.mtimeMs < maxAgeMs) continue;
      fs.rmSync(full, { force: true });
      removed.push(name);
    } catch {
      // gone already or not removable; try again next start
    }
  }
  return removed;
}
