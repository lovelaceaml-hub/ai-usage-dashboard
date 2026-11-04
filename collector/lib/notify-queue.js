// @ts-check
/**
 * collector/lib/notify-queue.js
 *
 * Hands notifications to the "AI Usage" menu-bar app instead of firing them
 * with `osascript`.
 *
 * Why: `osascript -e 'display notification'` is delivered by the Script Editor
 * process, so macOS attributes the banner to **Script Editor** — that is the
 * name and icon the user sees, and the only switch that controls it in System
 * Settings › Notifications. It is also silently dropped whenever Script Editor's
 * notifications happen to be off. Notifications posted by the menu-bar app come
 * from a real bundle (`com.anthony.ai-usage-menubar`, display name "AI Usage"),
 * so they carry the right name and get their own entry in System Settings.
 *
 * The channel is a small JSON file next to status.json — the same file the app
 * already polls every 30 seconds, so no new IPC is involved. The collector only
 * ever appends; the app marks what it has posted on its own side.
 */

import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

/** Keep the file small; the app only ever cares about recent entries. */
const MAX_ENTRIES = 25;

/**
 * Absolute path of the queue file for a given config.
 * @param {any} config
 * @returns {string}
 */
export function queuePathFor(config) {
  const dataDir = (config && config.dataDir) || 'data';
  return path.isAbsolute(dataDir)
    ? path.join(dataDir, 'notify-queue.json')
    : path.join(PROJECT_ROOT, dataDir, 'notify-queue.json');
}

/**
 * Append a notification for the menu-bar app to post.
 *
 * Writes via a temp file + rename so the app can never read a half-written
 * file. Never throws — a failed notification must not disturb the daemon.
 *
 * @param {string} message  Body text of the notification.
 * @param {(level:string, msg:string) => void} log
 * @param {any} config
 * @returns {boolean} true when the entry was queued.
 */
export function enqueueNotification(message, log, config) {
  const file = queuePathFor(config);
  try {
    /** @type {{nextId:number, pending:Array<{id:number,title:string,body:string,createdAt:string}>}} */
    let queue = { nextId: 1, pending: [] };
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed && Array.isArray(parsed.pending)) {
        queue = {
          nextId: Number.isFinite(parsed.nextId) ? parsed.nextId : parsed.pending.length + 1,
          pending: parsed.pending,
        };
      }
    } catch {
      // Missing or corrupt file: start a fresh queue rather than lose the ping.
    }

    const id = queue.nextId;
    queue.pending.push({
      id,
      title: 'AI Usage',
      body: String(message),
      createdAt: new Date().toISOString(),
    });
    queue.nextId = id + 1;
    if (queue.pending.length > MAX_ENTRIES) {
      queue.pending = queue.pending.slice(-MAX_ENTRIES);
    }

    // Unique temp name per process, removed if the write fails.
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(queue, null, 2));
      renameSync(tmp, file);
    } catch (writeErr) {
      try { rmSync(tmp, { force: true }); } catch { /* nothing to remove */ }
      throw writeErr;
    }
    return true;
  } catch (err) {
    try {
      log('warn', `notify: could not queue notification: ${(err && /** @type {any} */ (err).message) || err}`);
    } catch {
      // ignore
    }
    return false;
  }
}
