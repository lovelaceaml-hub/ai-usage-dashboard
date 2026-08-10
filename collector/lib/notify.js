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
import { enqueueNotification } from './notify-queue.js';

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
 * The "limit has reset" ping, in the two shapes delivery needs: one sentence
 * for a banner, and a title/body split for a dialog — where a bold headline
 * followed by the same words again just reads as stutter.
 *
 * @param {string} providerName
 * @param {string} windowLabel
 * @param {string} [verb] what happened, for wordings other than a rollover
 */
function resetPing(providerName, windowLabel, verb = 'has reset') {
  return {
    message: `${providerName}'s ${windowLabel} limit ${verb} — you're good to go.`,
    meta: {
      title: `${providerName}'s ${windowLabel} limit ${verb}`,
      body: "You're good to go.",
    },
  };
}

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

      fireNotification(message, log, config);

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
 * Providers whose window rollovers produce a reset ping in "every" mode.
 * Anthony asked for Claude and Codex only; Antigravity's buckets are neither
 * 5-hour nor weekly, so pinging on them would be noise.
 */
const DEFAULT_RESET_PING_PROVIDERS = ['claude', 'codex'];

/**
 * How far apart two resetsAt values must be before we treat them as different
 * windows. Both providers jitter their reported reset instant by a fraction of
 * a second on every poll (Claude reports 21:30:00.865986 then 21:30:00.121346;
 * Codex alternates 05:24:52 / 05:24:53), so a strict !== comparison would read
 * as a rollover on nearly every poll. A genuine rollover jumps by hours.
 */
const RESET_ADVANCE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * A provider may report an unused quota as "resets in one week" instead of
 * giving the fixed end of a real period. That makes the reported timestamp
 * move forward by the poll interval on every read. It is not a reset.
 *
 * When a provider supplies the actual window length, require a substantial
 * fraction of that length before calling a forward timestamp change a
 * rollover. Keep the existing jitter-only rule for providers that do not
 * expose a window length (Claude's OAuth payload is one of those).
 *
 * @param {{windowMinutes?: number}} window
 * @param {number} advanceMs
 * @returns {boolean}
 */
function isPlausibleRolloverAdvance(window, advanceMs) {
  const minutes = Number(window?.windowMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return true;
  return advanceMs >= minutes * 60 * 1000 * 0.5;
}

/**
 * Ping once for EVERY window rollover on the tracked providers, whatever the
 * utilization was. A rollover is detected by the window's reset boundary
 * advancing past the one we last recorded for that same window.
 *
 * Unlike the maxed-only path this keys state by (provider, window_key), so a
 * provider's 5-hour and weekly windows are tracked independently and both can
 * ping. A window seen for the first time is recorded silently — with no prior
 * boundary there is no rollover to report.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, {windows: Array<{key:string, label?:string, utilization:number|null, resetsAt:string|null}>}>} providerStates
 * @param {any} config
 * @param {(level:string, msg:string) => void} log
 * @param {{now?: Date, fire?: (message:string, log:(level:string,msg:string)=>void) => void}} [opts]
 */
function checkEveryWindowResets(db, providerStates, config, log, opts) {
  const fire = (opts && opts.fire) || fireNotification;
  const tracked =
    config?.notifications?.resetPingProviders || DEFAULT_RESET_PING_PROVIDERS;

  const getArm = db.prepare(
    'SELECT armed_resets_at FROM reset_arm_window WHERE provider = ? AND window_key = ?'
  );
  const setArm = db.prepare(
    `INSERT OR REPLACE INTO reset_arm_window (provider, window_key, armed_resets_at)
       VALUES (?, ?, ?)`
  );

  for (const provider of Object.keys(providerStates || {})) {
    if (!tracked.includes(provider)) continue;
    for (const window of (providerStates[provider] || {}).windows || []) {
      try {
        if (!window || !window.key || !window.resetsAt) continue;
        const currentMs = new Date(window.resetsAt).getTime();
        if (!Number.isFinite(currentMs)) continue;

        const existing = getArm.get(provider, window.key);
        if (!existing) {
          setArm.run(provider, window.key, window.resetsAt); // first sighting
          continue;
        }

        const armedMs = new Date(existing.armed_resets_at).getTime();
        if (!Number.isFinite(armedMs)) {
          setArm.run(provider, window.key, window.resetsAt);
          continue;
        }

        const advanceMs = currentMs - armedMs;
        // Only a forward jump beyond the jitter tolerance counts as a rollover.
        if (advanceMs <= RESET_ADVANCE_TOLERANCE_MS) continue;

        // An unused Codex quota can report a rolling "reset in N days" value
        // rather than a fixed reset boundary. Re-base that moving value so its
        // small increments cannot accumulate into a false reset notification.
        if (!isPlausibleRolloverAdvance(window, advanceMs)) {
          setArm.run(provider, window.key, window.resetsAt);
          continue;
        }

        const providerName = PROVIDER_NAMES[provider] || provider;
        const windowLabel = window.label || friendlyLabel(window.key);
        const ping = resetPing(providerName, windowLabel);
        fire(ping.message, log, config, ping.meta);
        setArm.run(provider, window.key, window.resetsAt);
      } catch (err) {
        try {
          log(
            'warn',
            `notify: every-reset check failed for ${provider}/${window && window.key}: ${(err && err.message) || err}`
          );
        } catch {
          // ignore
        }
      }
    }
  }
}

/**
 * Fire when a window's quota is topped up *without* its reset boundary moving
 * — the "gifted" refills Codex occasionally grants.
 *
 * checkEveryWindowResets cannot see these. It compares reset instants and
 * never reads utilization at all, so a refill inside the current window looks
 * identical to nothing happening.
 *
 * Deliberately strict, because the cost of a false positive is a dialog in the
 * middle of Anthony's screen. All four must hold:
 *   1. usage fell from >= dropFrom (50%) to <= dropTo (5%) — a 45-point cliff,
 *      not a slow decline;
 *   2. both the old and new reset times are known;
 *   3. the reset instant is unchanged within the same jitter tolerance the
 *      rollover check uses;
 *   4. that instant is still in the future.
 *
 * (3) keeps this quiet during an ordinary rollover — the boundary moves then,
 * and checkEveryWindowResets has already pinged. It also rules out a provider
 * switching data sources underneath us (Claude's statusline fallback reports a
 * different reset instant, or none), which would otherwise read as a cliff.
 *
 * (4) covers the case (3) misses: a window that rolls over while the provider
 * is still reporting the *old* boundary. Usage drops to nothing and the
 * boundary looks steady, but it has already passed — that is a rollover with a
 * lagging boundary, not a gift, and pinging it here would both use the wrong
 * words and duplicate the rollover ping that lands a poll later. A quota that
 * is genuinely topped up early is topped up inside a window still running.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, {windows: Array<{key:string, label?:string, utilization:number|null, resetsAt:string|null}>}>} providerStates
 * @param {any} config
 * @param {(level:string, msg:string) => void} log
 * @param {{fire?: (message:string, log:(level:string,msg:string)=>void, config:any, meta?:any) => void}} [opts]
 */
function checkSurpriseRefills(db, providerStates, config, log, opts) {
  const cfg = config?.notifications?.surpriseRefill || {};
  if (cfg.enabled === false) return;

  const dropFrom = Number.isFinite(cfg.dropFrom) ? cfg.dropFrom : 50;
  const dropTo = Number.isFinite(cfg.dropTo) ? cfg.dropTo : 5;
  const now = (opts && opts.now) || new Date();
  const fire = (opts && opts.fire) || fireNotification;
  const tracked =
    config?.notifications?.resetPingProviders || DEFAULT_RESET_PING_PROVIDERS;

  const getArm = db.prepare(
    'SELECT last_utilization, armed_resets_at FROM refill_arm WHERE provider = ? AND window_key = ?'
  );
  const setArm = db.prepare(
    `INSERT OR REPLACE INTO refill_arm (provider, window_key, last_utilization, armed_resets_at)
       VALUES (?, ?, ?, ?)`
  );

  for (const provider of Object.keys(providerStates || {})) {
    if (!tracked.includes(provider)) continue;
    for (const window of (providerStates[provider] || {}).windows || []) {
      try {
        if (!window || !window.key) continue;
        const utilization = window.utilization;
        if (!Number.isFinite(utilization)) continue;
        const resetsAt = window.resetsAt ?? null;

        const existing = getArm.get(provider, window.key);
        if (!existing) {
          // First sighting: record and say nothing. With no previous reading
          // there is no drop to report.
          setArm.run(provider, window.key, utilization, resetsAt);
          continue;
        }

        const previous = existing.last_utilization;
        const dropped =
          Number.isFinite(previous) && previous >= dropFrom && utilization <= dropTo;

        const stillRunning = windowStillRunning(resetsAt, now);

        if (dropped && stillRunning && boundaryUnchanged(existing.armed_resets_at, resetsAt)) {
          const providerName = PROVIDER_NAMES[provider] || provider;
          const windowLabel = window.label || friendlyLabel(window.key);
          const ping = resetPing(providerName, windowLabel, 'was topped up early');
          fire(ping.message, log, config, ping.meta);
        }

        setArm.run(provider, window.key, utilization, resetsAt);
      } catch (err) {
        try {
          log(
            'warn',
            `notify: refill check failed for ${provider}/${window && window.key}: ${(err && err.message) || err}`
          );
        } catch {
          // ignore
        }
      }
    }
  }
}

/**
 * True when two reset instants are the same boundary, allowing for the
 * sub-second jitter both providers show. Unknown on either side counts as
 * "changed" — an unknown boundary is not evidence of a steady one.
 *
 * @param {string|null|undefined} armedResetsAt
 * @param {string|null|undefined} currentResetsAt
 */
function boundaryUnchanged(armedResetsAt, currentResetsAt) {
  if (!armedResetsAt || !currentResetsAt) return false;
  const armedMs = new Date(armedResetsAt).getTime();
  const currentMs = new Date(currentResetsAt).getTime();
  if (!Number.isFinite(armedMs) || !Number.isFinite(currentMs)) return false;
  return Math.abs(currentMs - armedMs) <= RESET_ADVANCE_TOLERANCE_MS;
}

/**
 * True when a window's reset is still ahead of us — i.e. the window is running
 * and a top-up inside it would be a genuine gift. A boundary already in the
 * past means the window has rolled over and the provider simply hasn't
 * published the new one yet.
 *
 * @param {string|null|undefined} resetsAt
 * @param {Date} now
 */
function windowStillRunning(resetsAt, now) {
  if (!resetsAt) return false;
  const resetMs = new Date(resetsAt).getTime();
  if (!Number.isFinite(resetMs)) return false;
  return resetMs > now.getTime();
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

  // Runs in both modes: a top-up that leaves the reset boundary alone is
  // invisible to either rollover path below, since both reason about reset
  // instants rather than usage.
  checkSurpriseRefills(db, providerStates, config, log, opts);

  // "every" mode pings on every window rollover regardless of utilization, and
  // tracks each window separately. Default stays "maxed" (the original
  // behaviour: one window per provider, only after it hit 100%).
  if (config?.notifications?.resetPingMode === 'every') {
    return checkEveryWindowResets(db, providerStates, config, log, opts);
  }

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
          const ping = resetPing(providerName, windowLabel);
          fire(ping.message, log, config, ping.meta);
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

/** Hours between repeat "sign in again" pings while one outage drags on. */
const DEFAULT_AUTH_ALERT_COOLDOWN_HOURS = 6;

/**
 * Tell Anthony when a provider's sign-in has died.
 *
 * WHY THIS EXISTS
 *   A dead Claude OAuth session is the single failure that has taken this
 *   dashboard down repeatedly, and until now it announced itself only by the
 *   numbers quietly going blank: the collector kept polling, the refresh script
 *   kept failing once an hour into a log nobody reads, and the menu bar just
 *   showed "–%". On 2026-08-04 the session died at 01:40 and sat dead for
 *   twenty hours before anyone noticed. Nothing about that is discoverable —
 *   so the outage now speaks up.
 *
 * WHEN IT FIRES
 *   Once when the outage starts, then again every `authAlertCooldownHours`
 *   while it lasts (a stale nag beats silence — nothing works until he acts).
 *   The armed row is cleared the moment auth recovers, so the next outage is
 *   announced fresh. Only providers reporting `meta.authFailed` are considered,
 *   which today is Claude alone.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, {meta?: {authFailed?: boolean}, lastSuccessAt?: string|null}>} providerStates
 * @param {any} config
 * @param {(level:string, msg:string) => void} log
 * @param {{now?: Date, fire?: (message:string, log:(level:string,msg:string)=>void, config?:any, meta?:any) => void}} [opts]
 */
export function checkAuthNotifications(db, providerStates, config, log, opts) {
  if (config?.notifications?.enabled === false) return;
  if (config?.notifications?.notifyOnAuthFailure === false) return;

  const now = (opts && opts.now) || new Date();
  const fire = (opts && opts.fire) || fireNotification;
  const cooldownHours = Number.isFinite(config?.notifications?.authAlertCooldownHours)
    ? config.notifications.authAlertCooldownHours
    : DEFAULT_AUTH_ALERT_COOLDOWN_HOURS;

  // Reuses notify_state rather than adding a table: `key` is "auth:<provider>",
  // `fired_at` is when we last pinged, and `armed_resets_at` holds the outage's
  // identity (the last good reading) so a *different* outage re-fires at once
  // instead of waiting out the cooldown.
  const getState = db.prepare('SELECT fired_at, armed_resets_at FROM notify_state WHERE key = ?');
  const setState = db.prepare(
    `INSERT OR REPLACE INTO notify_state (key, fired_at, armed_resets_at) VALUES (?, ?, ?)`
  );
  const clearState = db.prepare('DELETE FROM notify_state WHERE key = ?');

  for (const provider of Object.keys(providerStates || {})) {
    try {
      const state = providerStates[provider] || {};
      const key = `auth:${provider}`;

      if (!state.meta?.authFailed) {
        clearState.run(key);
        continue;
      }

      const outageId = state.lastSuccessAt || '';
      const existing = getState.get(key);
      if (existing) {
        const sameOutage = (existing.armed_resets_at || '') === outageId;
        const firedMs = new Date(existing.fired_at).getTime();
        const quietFor = Number.isFinite(firedMs) ? now.getTime() - firedMs : Infinity;
        if (sameOutage && quietFor < cooldownHours * 60 * 60 * 1000) continue;
      }

      const providerName = PROVIDER_NAMES[provider] || provider;
      const title = `${providerName} sign-in expired`;
      const body =
        provider === 'claude'
          ? 'Usage numbers are frozen until you sign in again. Open Terminal, run claude, then type /login.'
          : `Usage numbers are frozen until you sign in to ${providerName} again.`;

      fire(`${title} — ${body}`, log, config, { title, body });
      setState.run(key, now.toISOString(), outageId);
      log('warn', `notify: ${provider} auth failed — told Anthony to sign in again`);
    } catch (err) {
      try {
        log('warn', `notify: auth-check failed for provider ${provider}: ${(err && err.message) || err}`);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Deliver a notification.
 *
 * Three deliveries, in decreasing forcefulness:
 *
 *   "popup"     — a Heads Up dialog in the middle of the screen that stays
 *                 until it is clicked. A window, not a notification, so no
 *                 Focus mode or System Settings switch can silence it.
 *   "app"       — a banner queued for the "AI Usage" menu-bar app, which posts
 *                 it from its own bundle so macOS attributes it correctly.
 *   "osascript" — `display notification`, which macOS attributes to **Script
 *                 Editor**: same banner, wrong name, and controlled by Script
 *                 Editor's switch in System Settings.
 *
 * Each falls through to the next when it fails, because a ping that can't be
 * delivered the loud way is still worth delivering the quiet way.
 *
 * @param {string} message
 * @param {(level:string, msg:string) => void} log
 * @param {any} [config]
 * @param {{title?: string}} [meta]
 */
function fireNotification(message, log, config, meta) {
  const delivery = config?.notifications?.delivery || 'app';
  if (delivery === 'popup') {
    if (firePopup(message, log, config, meta)) return;
    log('warn', 'notify: popup failed, falling back to a banner');
  }
  if (delivery === 'popup' || delivery === 'app') {
    if (enqueueNotification(message, log, config)) return;
    // Queueing failed (unwritable data dir): fall through to osascript rather
    // than drop the ping entirely.
    log('warn', 'notify: falling back to osascript delivery');
  }
  fireViaOsascript(message, log);
}

/** Where the popup helper lives when config doesn't say. */
const DEFAULT_POPUP_COMMAND = `${process.env.HOME || ''}/.local/bin/headsup`;

/**
 * Fire a click-to-dismiss dialog via the `headsup` helper (~/Projects/heads-up).
 *
 * Arguments go as an argv array, never through a shell — which is the whole
 * reason this helper exists rather than another osascript string. A title with
 * a quote or a backslash in it is just a string here.
 *
 * The helper returns as soon as the alert is queued; it does not wait for the
 * click, so the collector is never blocked by a dialog nobody is looking at.
 *
 * @param {string} message
 * @param {(level:string, msg:string) => void} log
 * @param {any} [config]
 * @param {{title?: string, body?: string}} [meta]
 * @returns {boolean} true when the helper accepted the alert
 */
function firePopup(message, log, config, meta) {
  const popup = config?.notifications?.popup || {};
  const command = popup.command || DEFAULT_POPUP_COMMAND;
  const args = [
    '--title', meta?.title || 'AI Usage',
    '--message', meta?.body || message,
    '--source', 'ai-usage',
  ];
  if (popup.button) {
    args.push('--button', popup.button);
    if (popup.url) args.push('--url', popup.url);
  }
  try {
    execFileSync(command, args, { timeout: 5000, stdio: 'ignore' });
    return true;
  } catch (err) {
    // Exit 3 means "queued, but the app isn't installed" — the alert is not
    // lost, so don't also fire a banner for the same event.
    if (err && /** @type {any} */ (err).status === 3) {
      log('warn', 'notify: Heads Up is not installed; alert queued for next run');
      return true;
    }
    log('warn', `notify: popup helper failed: ${(err && err.message) || err}`);
    return false;
  }
}

/**
 * Fire a macOS notification via osascript. Attributed to Script Editor.
 * @param {string} message
 * @param {(level:string, msg:string) => void} log
 */
function fireViaOsascript(message, log) {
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
