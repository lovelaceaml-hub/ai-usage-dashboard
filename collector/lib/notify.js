// @ts-check
/**
 * collector/lib/notify.js
 *
 * Mac notifications at configurable thresholds (default 80% and 95%).
 * De-duplicated per window + threshold using the notify_state table:
 * a notification only fires once per quota window, and re-arms when
 * the window's resets_at changes (new quota period).
 *
 * Fires via osascript — notification failure never crashes the daemon.
 */

import { execFileSync } from 'node:child_process';

/**
 * Format a reset time as a short human-readable string.
 * @param {string|null} resetsAt  ISO 8601 timestamp.
 * @returns {string}
 */
function formatReset(resetsAt) {
  if (!resetsAt) return 'unknown reset time';
  const resetMs = new Date(resetsAt).getTime();
  if (!Number.isFinite(resetMs)) return 'unknown reset time';

  const diffMs = resetMs - Date.now();
  if (diffMs < 0) return 'reset overdue';
  if (diffMs < 60 * 60 * 1000) {
    const mins = Math.round(diffMs / 60000);
    return `resets in ${mins} minute${mins === 1 ? '' : 's'}`;
  }

  // Format as a day + time: "Mon 3:24 AM"
  const d = new Date(resetsAt);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const day = days[d.getDay()];
  let hour = d.getHours();
  const ampm = hour >= 12 ? 'PM' : 'AM';
  if (hour > 12) hour -= 12;
  if (hour === 0) hour = 12;
  const min = String(d.getMinutes()).padStart(2, '0');
  return `resets ${day} ${hour}:${min} ${ampm}`;
}

const PROVIDER_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity' };

/**
 * Check alerts against notify_state and fire Mac notifications for any new
 * threshold crossings.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Array<{provider:string, windowKey:string, threshold:number, firedAt:string}>} alerts
 * @param {Record<string, {windows: Array<{key:string, utilization:number, resetsAt:string|null}>}>} providerStates
 * @param {any} config
 * @param {(level:string, msg:string) => void} log
 */
export function checkAndNotify(db, alerts, providerStates, config, log) {
  if (!Array.isArray(alerts) || alerts.length === 0) return;

  const getState = db.prepare(
    'SELECT fired_at, armed_resets_at FROM notify_state WHERE key = ?'
  );
  const setState = db.prepare(
    `INSERT OR REPLACE INTO notify_state (key, fired_at, armed_resets_at)
       VALUES (?, ?, ?)`
  );

  for (const alert of alerts) {
    try {
      const key = `${alert.provider}:${alert.windowKey}:${alert.threshold}`;

      // Find the actual window to get current utilization and resetsAt.
      const pState = providerStates[alert.provider];
      if (!pState) continue;
      const window = (pState.windows || []).find((w) => w.key === alert.windowKey);
      if (!window) continue;

      const currentResetsAt = window.resetsAt || null;
      const existing = getState.get(key);

      if (existing) {
        // Already fired. Re-arm only if the resets_at changed (new quota period).
        const armedResetsAt = existing.armed_resets_at || null;
        if (armedResetsAt === currentResetsAt) continue; // same window — skip
      }

      // Fire the notification.
      const providerName = PROVIDER_NAMES[alert.provider] || alert.provider;
      const windowLabel = window.label || alert.windowKey;
      const utilPct = Math.round(window.utilization);
      const resetStr = formatReset(currentResetsAt);
      const message = `${providerName} ${windowLabel} usage is at ${utilPct}% — ${resetStr}`;

      fireNotification(message, log);

      // Record that we fired.
      setState.run(key, new Date().toISOString(), currentResetsAt);
    } catch (err) {
      // Notification failures must never crash the daemon.
      try {
        log('warn', `notify: failed for alert ${JSON.stringify(alert)}: ${(err && err.message) || err}`);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Fire a macOS notification via osascript.
 * @param {string} message
 * @param {(level:string, msg:string) => void} log
 */
function fireNotification(message, log) {
  try {
    execFileSync('osascript', [
      '-e',
      `display notification "${escapeAppleScript(message)}" with title "AI Usage"`,
    ], { timeout: 5000 });
  } catch (err) {
    log('warn', `notify: osascript failed: ${(err && err.message) || err}`);
  }
}

/**
 * Escape a string for AppleScript double-quoted context.
 * @param {string} s
 * @returns {string}
 */
function escapeAppleScript(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
