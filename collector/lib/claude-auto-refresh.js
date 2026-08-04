// @ts-check
/**
 * collector/lib/claude-auto-refresh.js
 *
 * Self-heal helper for Claude OAuth token expiry.
 *
 * POLICY: the collector daemon NEVER spawns `claude` and NEVER writes the
 * Keychain itself. When it detects an auth failure on the Claude limits path it
 * may only ask launchd to run the official refresh LaunchAgent
 * (com.anthony.ai-usage-claude-refresh), which runs the real `claude` CLI — the
 * only thing allowed to refresh the token.
 *
 * The cooldown logic is separated from the launchctl side effect so it can be
 * unit-tested without touching launchd. A cooldown is essential: if the login
 * has actually been revoked, refreshing will keep failing, and without a floor
 * between attempts every auth-failed poll (every ~180s) would spawn a refresh —
 * a tight loop. The cooldown caps that to one kickstart per cooldownMin.
 */

import { spawn } from "node:child_process";

const DEFAULT_COOLDOWN_MIN = 60;
export const CLAUDE_REFRESH_LABEL = "com.anthony.ai-usage-claude-refresh";

/**
 * Pure cooldown decision. Returns true when a refresh kickstart is allowed.
 *
 * @param {object} opts
 * @param {boolean} opts.enabled           autoRefresh.enabled from config
 * @param {number|null|undefined} opts.lastKickstartAt  epoch ms of the last kickstart, or null if never
 * @param {number} opts.now                current time, epoch ms
 * @param {number} [opts.cooldownMin]      minutes that must elapse between kickstarts
 * @returns {boolean}
 */
export function shouldKickstart({ enabled, lastKickstartAt, now, cooldownMin = DEFAULT_COOLDOWN_MIN }) {
  if (!enabled) return false;
  if (typeof now !== "number" || !Number.isFinite(now)) return false;
  // Never kicked before => always allowed.
  if (typeof lastKickstartAt !== "number" || !Number.isFinite(lastKickstartAt)) return true;
  const cooldownMs = Math.max(0, cooldownMin) * 60 * 1000;
  return now - lastKickstartAt >= cooldownMs;
}

/**
 * Read the autoRefresh sub-config off a loaded config object, with safe defaults.
 * @param {any} config
 * @returns {{enabled:boolean, intervalHours:number, cooldownMin:number}}
 */
export function getAutoRefreshConfig(config) {
  const ar = config?.providers?.claude?.autoRefresh;
  return {
    enabled: !!(ar && ar.enabled),
    intervalHours: (ar && typeof ar.intervalHours === "number") ? ar.intervalHours : 4,
    cooldownMin: (ar && typeof ar.cooldownMin === "number") ? ar.cooldownMin : DEFAULT_COOLDOWN_MIN,
  };
}

/**
 * Ask launchd to run the Claude refresh LaunchAgent now, subject to the cooldown.
 *
 * Never throws — any failure is logged and swallowed so a refresh problem can
 * never break collection. Returns whether a kickstart was actually attempted.
 *
 * @param {object} opts
 * @param {any} opts.config                loaded config.json object
 * @param {number|null} opts.lastKickstartAt  epoch ms of the last attempt (null if never)
 * @param {number} opts.now                current time, epoch ms
 * @param {number} opts.uid                numeric uid (process.getuid())
 * @param {(level:"info"|"warn"|"error", msg:string)=>void} opts.log
 * @param {(cmd:string, args:string[], cb:(err:any)=>void)=>void} [opts.exec]  injectable for tests
 * @returns {boolean} true if a kickstart was attempted (cooldown passed)
 */
export function maybeKickstartRefresh({ config, lastKickstartAt, now, uid, log, exec }) {
  const ar = getAutoRefreshConfig(config);
  if (!shouldKickstart({ enabled: ar.enabled, lastKickstartAt, now, cooldownMin: ar.cooldownMin })) {
    return false;
  }

  const target = `gui/${uid}/${CLAUDE_REFRESH_LABEL}`;
  try {
    const runner = exec || ((cmd, args, cb) => {
      // LaunchAgents can hang while synchronously waiting for launchctl to report
      // on another LaunchAgent in the same GUI domain. Detach the tiny kickstart
      // command so an expired Claude token can never delay collector startup or
      // block the dashboard from coming online.
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
      child.once('error', (err) => cb(err));
      child.once('spawn', () => cb(null));
      child.unref();
    });
    log?.("info", `claude auto-refresh: kickstarting ${target} (token auth failed)`);
    runner("launchctl", ["kickstart", target], (err) => {
      if (err) {
        log?.("warn", `claude auto-refresh: kickstart failed: ${(err && err.message) || err}`);
      } else {
        log?.("info", `claude auto-refresh: kickstart of ${target} accepted`);
      }
    });
  } catch (err) {
    // Must never break collection.
    log?.("warn", `claude auto-refresh: kickstart threw: ${(err && /** @type {any} */ (err).message) || err}`);
  }
  return true;
}
