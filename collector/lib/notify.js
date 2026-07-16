// @ts-check
/**
 * Notification module for the AI Usage collector daemon.
 *
 * Fires macOS notifications when a provider's utilization crosses an alert
 * threshold. De-duplicated per window+threshold: once a notification fires for
 * a given (provider, windowKey, threshold) combination, it won't fire again
 * until the window's resets_at changes (i.e. a new billing period starts).
 *
 * Zero external dependencies — uses osascript (built into macOS) and the
 * notify_state SQLite table the schema already creates.
 */

import { execFileSync } from 'node:child_process';

/**
 * @typedef {Object} Alert
 * @property {string} provider
 * @property {string} windowKey
 * @property {number} threshold
 * @property {string} firedAt
 */

/**
 * @typedef {Object} ProviderStatus
 * @property {Array<{key:string, label:string, utilization:number, resetsAt?:string|null}>} windows
 */

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const PROVIDER_DISPLAY = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
};

/**
 * Format an ISO date string as a friendly local reset time:
 * "Mon 3:24 AM", "today 11:00 PM", etc.
 * @param {string|null|undefined} iso
 * @returns {string}
 */
function friendlyReset(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const time = d.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
    if (sameDay) return `today ${time}`;
    const day = DOW_LABELS[d.getDay()] || '';
    return `${day} ${time}`;
  } catch {
    return '';
  }
}

/**
 * Send a macOS notification via osascript.
 * @param {string} message  Notification body text.
 * @param {string} title    Notification title.
 */
function sendNotification(message, title) {
  const script = `display notification "${message.replace(/"/g, '\\"')}" with title "${title.replace(/"/g, '\\"')}"`;
  execFileSync('osascript', ['-e', script], { timeout: 5000 });
}

/**
 * Check all current alerts against the notify_state table and fire macOS
 * notifications for any that haven't been sent yet (or whose window has
 * reset since the last notification).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Alert[]} alerts           Current alerts from computeAlerts().
 * @param {object} config            Parsed config.json.
 * @param {Record<string, ProviderStatus>} providerStates  Provider runtime states.
 * @param {(level: string, msg: string) => void} log  Logging function.
 */
export function checkAndNotify(db, alerts, config, providerStates, log) {
  if (!alerts || !alerts.length) return;

  for (const alert of alerts) {
    try {
      const stateKey = `${alert.provider}:${alert.windowKey}:${alert.threshold}`;

      // Find the window data for this alert to get resetsAt and utilization.
      const providerState = providerStates[alert.provider];
      const windows = providerState ? providerState.windows || [] : [];
      const window = windows.find((w) => w.key === alert.windowKey);
      const currentResetsAt = window && window.resetsAt ? String(window.resetsAt) : null;
      const utilization = window ? Math.round(window.utilization) : alert.threshold;

      // Check if we already notified for this key.
      const existing = db.prepare(
        'SELECT fired_at, armed_resets_at FROM notify_state WHERE key = ?'
      ).get(stateKey);

      if (existing) {
        // Already fired. Only re-fire if the window has reset (resets_at changed).
        const armedResetsAt = existing.armed_resets_at || null;
        if (!currentResetsAt || currentResetsAt === armedResetsAt) {
          // Same billing period — skip.
          continue;
        }
        // resets_at changed → new billing period, re-fire.
      }

      // Build the notification message.
      const providerName = PROVIDER_DISPLAY[alert.provider] || alert.provider;
      const windowLabel = window && window.label
        ? String(window.label).toLowerCase()
        : alert.windowKey;
      const resetStr = friendlyReset(currentResetsAt);
      const resetSuffix = resetStr ? ` — resets ${resetStr}` : '';
      const message = `${providerName} ${windowLabel} usage at ${utilization}%${resetSuffix}`;

      // Fire the notification.
      try {
        sendNotification(message, 'AI Usage');
        log('info', `Notification fired: ${message}`);
      } catch (err) {
        log('warn', `Notification display failed (non-fatal): ${(err && /** @type {any} */ (err).message) || err}`);
        // Still record the state so we don't spam retries.
      }

      // Record that we fired this notification.
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO notify_state (key, fired_at, armed_resets_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET fired_at = excluded.fired_at, armed_resets_at = excluded.armed_resets_at`
      ).run(stateKey, now, currentResetsAt);
    } catch (err) {
      // Notification failures must NEVER crash the daemon.
      try {
        log('warn', `checkAndNotify error for ${alert.provider}:${alert.windowKey}:${alert.threshold}: ${(err && /** @type {any} */ (err).message) || err}`);
      } catch {
        // Even logging can fail — swallow everything.
      }
    }
  }
}

/**
 * Fire a single test notification (called from POST /api/test-notification).
 * Returns an object describing the result.
 * @param {(level: string, msg: string) => void} log
 * @returns {{ ok: boolean, message: string }}
 */
export function fireTestNotification(log) {
  try {
    sendNotification('This is a test notification from the AI Usage Dashboard.', 'AI Usage');
    log('info', 'Test notification fired successfully.');
    return { ok: true, message: 'Test notification sent.' };
  } catch (err) {
    const errMsg = (err && /** @type {any} */ (err).message) || String(err);
    log('warn', `Test notification failed: ${errMsg}`);
    return { ok: false, message: `Notification failed: ${errMsg}` };
  }
}
