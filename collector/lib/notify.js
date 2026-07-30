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
  // Master off switch: notifications.enabled=false silences every Mac alert.
  if (config?.notifications?.enabled === false) return;
  // Per-kind switch: Anthony wants ONLY the "limit has reset" ping, so the
  // 80%/95% threshold alerts are off via notifications.notifyOnThreshold.
  if (config?.notifications?.notifyOnThreshold === false) return;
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

const MAXED_THRESHOLD = 99.5;

/**
 * Turn a snake_case window key into a friendly fallback label, e.g.
 * "seven_day" -> "Seven Day".
 * @param {string} key
 * @returns {string}
 */
function friendlyLabel(key) {
  return String(key)
    .split('_')
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Check each provider's windows for a MAXED -> RESET transition and fire a
 * one-time "limit has reset" notification. Distinct from checkAndNotify's
 * 80/95% threshold alerts. Uses the reset_arm table to remember which window
 * a provider was maxed out on, then fires once that window's reset has
 * actually passed (or a new period has begun) and nothing on that same
 * window key is currently maxed.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, {windows: Array<{key:string, label?:string, utilization:number|null, resetsAt:string|null}>}>} providerStates
 * @param {any} config
 * @param {(level:string, msg:string) => void} log
 * @param {{now?: Date, fire?: (message:string, log:(level:string,msg:string)=>void) => void}} [opts]
 */
export function checkResetNotifications(db, providerStates, config, log, opts) {
  // Master off switch: notifications.enabled=false silences every Mac alert.
  if (config?.notifications?.enabled === false) return;
  const notifyOnReset = config?.notifications?.notifyOnReset !== false;
  if (!notifyOnReset) return;

  const now = (opts && opts.now) || new Date();
  const fire = (opts && opts.fire) || fireNotification;

  const getArm = db.prepare(
    'SELECT window_key, armed_resets_at FROM reset_arm WHERE provider = ?'
  );
  const upsertArm = db.prepare(
    `INSERT OR REPLACE INTO reset_arm (provider, window_key, armed_resets_at)
       VALUES (?, ?, ?)`
  );
  const deleteArm = db.prepare('DELETE FROM reset_arm WHERE provider = ?');

  for (const provider of Object.keys(providerStates || {})) {
    try {
      const pState = providerStates[provider];
      const allWindows = (pState && pState.windows) || [];

      // Only windows we can actually track a reset for: not expired, has a
      // usable utilization reading, and a valid, non-null ISO resetsAt.
      const liveWindows = allWindows.filter((w) => {
        if (!w || w.utilization == null || !w.resetsAt) return false;
        const t = new Date(w.resetsAt).getTime();
        if (!Number.isFinite(t)) return false;
        return t > now.getTime(); // not expired
      });
      const maxedWindows = liveWindows.filter((w) => w.utilization >= MAXED_THRESHOLD);

      // --- FIRE check (using the arm state as it was BEFORE this poll's arming) ---
      const existing = getArm.get(provider);
      if (existing) {
        const armedKey = existing.window_key;
        const armedResetsAt = existing.armed_resets_at;
        const currentSameKey = allWindows.find((w) => w && w.key === armedKey);

        const resetPassed =
          !!armedResetsAt && new Date(armedResetsAt).getTime() <= now.getTime();
        const resetAdvanced =
          !!currentSameKey &&
          !!currentSameKey.resetsAt &&
          currentSameKey.resetsAt !== armedResetsAt;
        const currentlyMaxedSameKey = maxedWindows.some((w) => w.key === armedKey);

        if ((resetPassed || resetAdvanced) && !currentlyMaxedSameKey) {
          const providerName = PROVIDER_NAMES[provider] || provider;
          const windowLabel = (currentSameKey && currentSameKey.label) || friendlyLabel(armedKey);
          const message = `${providerName}'s ${windowLabel} limit has reset — you're good to go.`;
          fire(message, log);
          deleteArm.run(provider);
        }
      }

      // --- ARM (re-check current state; the fire step above may have cleared it) ---
      if (maxedWindows.length > 0) {
        let binding = maxedWindows[0];
        for (const w of maxedWindows) {
          if (new Date(w.resetsAt).getTime() > new Date(binding.resetsAt).getTime()) {
            binding = w;
          }
        }
        const current = getArm.get(provider);
        if (!current || current.window_key !== binding.key || current.armed_resets_at !== binding.resetsAt) {
          upsertArm.run(provider, binding.key, binding.resetsAt);
        }
      }
    } catch (err) {
      try {
        log('warn', `notify: reset-check failed for provider ${provider}: ${(err && err.message) || err}`);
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
