// @ts-check
/**
 * Incremental reader for append-only JSONL files that may also be rotated or
 * replaced (a new file at the same path). Tracks BYTE offsets — never string
 * lengths — so multi-byte UTF-8 is handled correctly. Only complete lines
 * (terminated by \n) are consumed; a partial trailing line stays unread until its
 * newline arrives. Never throws on a missing file.
 */

import { statSync, openSync, readSync, closeSync } from 'node:fs';

const NL = 0x0a; // '\n'
const CR = 0x0d; // '\r'

/**
 * @typedef {{inode:(number|null), bytesRead:number, mtime:(string|null), lineCount:number}} FileCursor
 * @typedef {{lineNo:number, text:string}} JsonlLine
 */

/**
 * Read newly-appended complete lines from a JSONL file.
 *
 * Rotation/replacement detection: if the inode changed OR the file is now smaller
 * than bytesRead, the file is treated as brand new (offset and lineCount reset to 0).
 *
 * @param {string} path
 * @param {FileCursor|null|undefined} cursor Previous cursor, or null for a fresh start.
 * @returns {{lines:JsonlLine[], cursor:FileCursor}}
 */
export function readNewLines(path, cursor) {
  const prev = normalizeCursor(cursor);

  /** @type {import('node:fs').Stats} */
  let st;
  try {
    st = statSync(path);
  } catch (err) {
    // Missing file (ENOENT) or transient stat error: return nothing, cursor unchanged.
    if (err && /** @type {any} */ (err).code === 'ENOENT') {
      return { lines: [], cursor: prev };
    }
    return { lines: [], cursor: prev };
  }

  const inode = Number(st.ino);
  const size = st.size;
  const mtime = st.mtime instanceof Date ? st.mtime.toISOString() : new Date().toISOString();

  // Decide starting offset. Reset on rotation (inode change) or truncation (shrink).
  let startByte = prev.bytesRead;
  let lineCount = prev.lineCount;
  const rotated =
    (prev.inode != null && inode !== prev.inode) || size < prev.bytesRead;
  if (rotated) {
    startByte = 0;
    lineCount = 0;
  }

  // Nothing new to read.
  if (size <= startByte) {
    return {
      lines: [],
      cursor: { inode, bytesRead: startByte, mtime, lineCount },
    };
  }

  const len = size - startByte;
  const buf = Buffer.allocUnsafe(len);
  let bytesReadNow = 0;
  let fd;
  try {
    fd = openSync(path, 'r');
    bytesReadNow = readSync(fd, buf, 0, len, startByte);
  } catch {
    // Could not open/read right now — leave cursor advanced only by inode/mtime.
    return { lines: [], cursor: { inode, bytesRead: startByte, mtime, lineCount } };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }

  const region = buf.subarray(0, bytesReadNow);
  const lastNl = region.lastIndexOf(NL);

  // No complete line available yet: the whole region is a partial trailing line.
  if (lastNl === -1) {
    return { lines: [], cursor: { inode, bytesRead: startByte, mtime, lineCount } };
  }

  /** @type {JsonlLine[]} */
  const lines = [];
  let lineStart = 0;
  for (let i = 0; i <= lastNl; i++) {
    if (region[i] !== NL) continue;
    lineCount += 1; // absolute 1-based line number in the file
    let end = i;
    if (end > lineStart && region[end - 1] === CR) end -= 1; // strip trailing \r
    // Empty/whitespace lines are counted (lineNo advances) but not emitted.
    if (end > lineStart) {
      const text = region.toString('utf8', lineStart, end);
      if (text.trim().length > 0) {
        lines.push({ lineNo: lineCount, text });
      }
    }
    lineStart = i + 1;
  }

  const consumed = lastNl + 1; // bytes up to and including the last newline
  return {
    lines,
    cursor: { inode, bytesRead: startByte + consumed, mtime, lineCount },
  };
}

/**
 * @param {FileCursor|null|undefined} cursor
 * @returns {FileCursor}
 */
function normalizeCursor(cursor) {
  if (!cursor) return { inode: null, bytesRead: 0, mtime: null, lineCount: 0 };
  return {
    inode: cursor.inode == null ? null : Number(cursor.inode),
    bytesRead: Number(cursor.bytesRead) || 0,
    mtime: cursor.mtime == null ? null : String(cursor.mtime),
    lineCount: Number(cursor.lineCount) || 0,
  };
}

/**
 * Returns a `maybeYield()` function that gives the event loop a breath every
 * `n`th call. The collector daemon parses transcript lines synchronously in
 * long loops; without these yields a big batch (e.g. an active session that
 * grew by megabytes) freezes the HTTP server and every timer for seconds at a
 * time. Call it once per parsed line inside any long parse loop.
 * @param {number} [n]
 * @returns {() => Promise<void>|undefined}
 */
export function makeLoopYielder(n = 500) {
  let count = 0;
  return function maybeYield() {
    if (++count % n !== 0) return undefined;
    return new Promise((resolve) => setImmediate(resolve));
  };
}
