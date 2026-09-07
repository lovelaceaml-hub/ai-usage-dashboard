/**
 * collector/providers/claude.js
 *
 * Data-source provider for Claude Code / claude.ai usage. See collector/providers/INTERFACE.md
 * for the contract and docs/DATA-SOURCES.md for where every field comes from.
 *
 * Never imports another provider or dashboard code. Never logs secrets. The daemon never
 * refreshes OAuth tokens itself and never spawns `claude` or writes the Keychain — the
 * official Claude Code CLI owns refresh. When the token is expired the daemon may only ask
 * launchd to run the refresh LaunchAgent (com.anthony.ai-usage-claude-refresh), which runs
 * that CLI; otherwise it just goes stale and waits.
 */
import { glob, readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderError } from "../lib/provider-error.js";
import { readNewLines, makeLoopYielder } from "../lib/jsonl-cursor.js";

// ---------------------------------------------------------------------------------------
// Parse-error counter (Hard rule #3: tolerate unknown/missing fields, surface a counter,
// never crash). Reset on read, per INTERFACE.md guidance that "reset per call is fine".
// ---------------------------------------------------------------------------------------
let parseErrorCount = 0;

/** @returns {number} malformed-line count observed since the last call; resets it to 0. */
export function getParseErrors() {
  const n = parseErrorCount;
  parseErrorCount = 0;
  return n;
}

const LIMIT_BUCKETS = {
  five_hour: "5-hour",
  seven_day: "Weekly",
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet",
  seven_day_fable: "Weekly Fable",
  seven_day_fable_5: "Weekly Fable 5",
  fable: "Weekly Fable",
};

const STATUSLINE_BUCKETS = {
  five_hour: "5-hour",
  seven_day: "Weekly",
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet",
  seven_day_fable: "Weekly Fable",
  seven_day_fable_5: "Weekly Fable 5",
  fable: "Weekly Fable",
};

// The OAuth endpoint now also returns an explicit `limits` array. Only model names that
// are already part of the dashboard's public vocabulary get a model-scoped window. This
// is deliberately a closed mapping: an internal model/capacity codename must not become a
// user-facing dashboard row just because it happens to carry a numeric percentage.
const MODEL_SCOPED_LIMITS = [
  { key: "seven_day_fable_5", label: "Weekly Fable 5", names: ["fable 5", "fable-5"] },
  { key: "seven_day_fable", label: "Weekly Fable", names: ["fable"] },
  { key: "seven_day_opus", label: "Weekly Opus", names: ["opus"] },
  { key: "seven_day_sonnet", label: "Weekly Sonnet", names: ["sonnet"] },
];

// The desktop app's statusline payload fabricates five_hour.resets_at as exactly
// capturedAt + 3600s (it doesn't actually know the real reset time). We detect that
// signature and refuse to present it as a real reset.
const FABRICATED_RESET_GAP_MS = 3_600_000;
const FABRICATED_RESET_EPSILON_MS = 90_000;

/**
 * How long a "you are signed in" reading from data/claude-auth-state.json may keep us from
 * reporting a live auth failure. Long enough to ride out a normal token renewal, far short
 * of letting a forgotten file hide a dead session.
 */
const DEFAULT_AUTH_STATE_TRUST_MINUTES = 15;

/** Keychain entry Claude Code has historically kept its login in. */
const DEFAULT_KEYCHAIN_SERVICE = "Claude Code-credentials";

/** How many candidate entries a single sweep may open. See resolveOauth(). */
const KEYCHAIN_SWEEP_LIMIT = 6;

/**
 * How long a fruitless sweep is trusted before the next poll tries again. Ruling
 * (2026-09-07T18:26Z): 15 minutes. A sweep that finds nothing is not necessarily proof
 * there is no usable login, it can just as easily land on a moment Claude Code is mid
 * refresh with the access token briefly absent from its Keychain entry. Sweeping only
 * once per process turned that one unlucky moment into a permanent "sign-in expired"
 * verdict until the collector was restarted by hand.
 */
const KEYCHAIN_SWEEP_RETRY_MS = 15 * 60 * 1000;

/**
 * How long the "login present but mid refresh" verdict is trusted before the collector
 * stops giving Claude Code the benefit of the doubt and lets the ordinary "sign-in
 * expired" alert fire. A login that has carried a claudeAiOauth block with no
 * accessToken for this long is not really mid refresh anymore, it is a login that
 * quietly died (for example a spent refresh token whose replacement was never written,
 * the 2026-08-04 outage shape) and data/claude-auth-state.json cannot be trusted to
 * catch every such case on its own (see tryStatuslineFallback()).
 */
const KEYCHAIN_MID_REFRESH_MAX_MS = 60 * 60 * 1000;

/**
 * Remembered for the life of the process once an entry is known to work.
 * `{ service, account }` — the account half is not optional, see resolveOauth().
 * @type {{ service: string, account: string|null }|null}
 */
let resolvedKeychainEntry = null;

/**
 * Epoch ms of the last sweep that ran and found nothing, or null when the next call
 * should sweep immediately (never swept yet, or a reason to look again just fired).
 * @type {number|null}
 */
let lastKeychainSweepAt = null;

/**
 * Remembers the last sweep's mid-refresh verdict so a call made inside the retry
 * window (which skips sweeping and so cannot recompute it) still reports the same
 * "present but mid refresh" detail instead of quietly reverting to the plain "no
 * usable login" wording for up to KEYCHAIN_SWEEP_RETRY_MS.
 */
let lastSweepFoundMidRefresh = false;

/**
 * Remembers the last sweep's timed-out verdict the same way lastSweepFoundMidRefresh
 * remembers the mid-refresh one, so a call made inside the retry window (which skips
 * sweeping) still throws the "over 60 minutes" auth error instead of quietly falling
 * back to the generic "no usable login" one, which would wrongly clear authFailed.
 */
let lastSweepMidRefreshTimedOut = false;

/**
 * Epoch ms of the first sweep that found the login present but mid refresh, or null
 * when no such streak is currently in progress. Reset to null ONLY when a sweep finds a
 * usable login (or the test hook below), never on timeout, so a login that is still
 * stuck on the next sweep is recognized as still past the bound rather than getting a
 * fresh KEYCHAIN_MID_REFRESH_MAX_MS grace period. Bounds how long
 * loginPresentButMidRefresh may keep suppressing the ordinary "sign-in expired" alert;
 * see KEYCHAIN_MID_REFRESH_MAX_MS.
 * @type {number|null}
 */
let midRefreshFirstSeenAt = null;

/** Test hook: injectable clock for the sweep retry timer. Pass a function returning
 *  epoch ms; pass a falsy value to restore Date.now(). */
let keychainClockNow = () => Date.now();
export function setKeychainSweepClockForTest(fn) {
  keychainClockNow = typeof fn === "function" ? fn : () => Date.now();
}

/** Test hook: forget which Keychain entry was chosen and let the next call sweep again. */
export function resetKeychainResolution() {
  resolvedKeychainEntry = null;
  lastKeychainSweepAt = null;
  lastSweepFoundMidRefresh = false;
  lastSweepMidRefreshTimedOut = false;
  midRefreshFirstSeenAt = null;
}

/**
 * True when resetsAt looks like the desktop statusline's fabricated
 * `capturedAt + exactly 3600s` value rather than a real reset time. Accepts resetsAt as
 * epoch seconds or an ISO string. False (never fabricated) on any unparseable input, so the
 * check self-disables if inputs are missing/malformed rather than hiding real data. Pure,
 * exported for tests.
 *
 * @param {number|string|null|undefined} resetsAt
 * @param {string|null|undefined} capturedAtIso
 * @returns {boolean}
 */
export function isFabricatedReset(resetsAt, capturedAtIso) {
  let resetMs;
  if (typeof resetsAt === "number" && Number.isFinite(resetsAt)) {
    resetMs = resetsAt * 1000;
  } else if (typeof resetsAt === "string") {
    resetMs = Date.parse(resetsAt);
  } else {
    return false;
  }
  if (!Number.isFinite(resetMs)) return false;

  const capturedMs = typeof capturedAtIso === "string" ? Date.parse(capturedAtIso) : NaN;
  if (!Number.isFinite(capturedMs)) return false;

  const gap = resetMs - capturedMs;
  return Math.abs(gap - FABRICATED_RESET_GAP_MS) <= FABRICATED_RESET_EPSILON_MS;
}

/**
 * GET https://api.anthropic.com/api/oauth/usage — the authoritative source for the
 * account-wide 5-hour/weekly/weekly-per-model limit percentages.
 *
 * Selection order:
 *  1. Try the OAuth usage endpoint (Keychain token). On success, use it (source "oauth_api").
 *  2. If that fails with kind "auth" (expired token / 401 — the daemon can't refresh it,
 *     only Claude Code itself can), fall back to the local statusline snapshot written by
 *     scripts/claude-statusline.js, if one exists (source "statusline_file").
 *  3. If neither is available, rethrow the auth error so the caller marks us stale.
 *
 * @param {object} ctx
 * @returns {Promise<{windows: object[], meta: object, source: string}>}
 */
export async function collectLimits(ctx) {
  try {
    return await collectLimitsViaOAuth(ctx);
  } catch (err) {
    if (err instanceof ProviderError && err.kind === "auth") {
      const fallback = await tryStatuslineFallback(ctx, err);
      if (fallback) {
        // A successful fallback used to return silently, which hid two things:
        // nothing appeared in the log while the numbers quietly froze, and the
        // caller's token-refresh self-heal never fired because it only runs on a
        // thrown auth error. Both are why the 2026-07-30 freeze ran for hours.
        ctx.log?.(
          "warn",
          `claude: OAuth token unusable (${err.message}); serving statusline snapshot from ${
            fallback.meta?.capturedAt || "unknown time"
          }`
        );
        return { ...fallback, authRecoveryNeeded: true };
      }
    }
    throw err;
  }
}

/**
 * Reads one Keychain entry and returns its `claudeAiOauth` block, or null when the entry is
 * missing, unreadable, not JSON, or carries no access token. Never throws, never logs a
 * value — only ever the entry's key names, which are not secret.
 */
async function readOauthEntry(ctx, service, account) {
  let raw;
  try {
    raw = await ctx.secrets.readKeychain(service, account ?? undefined);
  } catch {
    return { oauth: null, hadOauthBlock: false }; // absent, or unreadable by this process
  }
  let creds;
  try {
    creds = JSON.parse(raw);
  } catch {
    return { oauth: null, hadOauthBlock: false };
  }
  const oauth = creds?.claudeAiOauth;
  if (!oauth?.accessToken) {
    ctx.log?.(
      "info",
      `claude: Keychain entry "${service}"${
        account ? ` (account "${account}")` : ""
      } holds no OAuth access token (fields present: ${
        Object.keys(creds ?? {}).join(", ") || "none"
      })`
    );
    return { oauth: null, hadOauthBlock: Boolean(oauth) };
  }
  return { oauth, hadOauthBlock: true };
}

/**
 * Candidate Keychain entries, most-likely first, so the sweep finds the login in its first
 * couple of reads instead of walking ~56 entries.
 *
 * Order: the exact configured service before its hashed siblings, and within either, the
 * account named after the logged-in user before anything else — that is where Claude Code
 * has always put the real login. Everything else follows in discovery order.
 *
 * Exported for tests.
 *
 * @param {Array<{service: string, account: string|null}>} entries
 * @param {string} configuredService
 * @param {string|null} username
 */
export function rankKeychainCandidates(entries, configuredService, username) {
  const score = (e) =>
    (e.service === configuredService ? 0 : 2) + (username && e.account === username ? 0 : 1);
  return entries
    .map((e, i) => ({ e, i, s: score(e) }))
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.e);
}

/**
 * Finds the Keychain entry that actually holds a usable Claude Code login.
 *
 * A service name does not identify one entry, and assuming it did is what broke this for
 * two days. Claude Code keeps its login under service "Claude Code-credentials", account
 * <username>. On 2026-08-05 an MCP OAuth flow wrote a SECOND item under that same service
 * name with account "unknown", carrying only `mcpOAuth`. `security find-generic-password
 * -s <service> -w` returns just one match, and it returned the MCP-only one — so the app
 * reported the login as missing while it sat in the Keychain, valid, the whole time.
 *
 * So: enumerate (service, account) pairs and pick the one that actually contains a login.
 * Once found it is remembered; while nothing is found the sweep retries every KEYCHAIN_SWEEP_RETRY_MS.
 */
async function resolveOauth(ctx) {
  const configured =
    ctx.config?.providers?.claude?.keychainService || DEFAULT_KEYCHAIN_SERVICE;
  let sawOauthBlock = false;

  // A remembered entry first, then the bare service name — the latter still resolves on a
  // Mac where nothing shadows it, and costs one read.
  const firstTries = resolvedKeychainEntry
    ? [resolvedKeychainEntry, { service: configured, account: null }]
    : [{ service: configured, account: null }];
  for (const cand of firstTries) {
    const { oauth, hadOauthBlock } = await readOauthEntry(ctx, cand.service, cand.account);
    sawOauthBlock = sawOauthBlock || hadOauthBlock;
    if (oauth) {
      resolvedKeychainEntry = cand;
      lastSweepFoundMidRefresh = false;
      lastSweepMidRefreshTimedOut = false;
      midRefreshFirstSeenAt = null;
      return { oauth, sawOauthBlock: true, loginPresentButMidRefresh: false };
    }
  }

  // An entry that worked before and just stopped — Claude Code signed into a different
  // account, the item was deleted, a new duplicate now shadows it — must not leave the
  // provider stuck. Without this the sweep timer is still set from the run that
  // succeeded, so nothing would look again for up to KEYCHAIN_SWEEP_RETRY_MS.
  if (resolvedKeychainEntry) {
    ctx.log?.(
      "info",
      `claude: Keychain entry "${resolvedKeychainEntry.service}" (account "${
        resolvedKeychainEntry.account ?? "—"
      }") stopped resolving; looking again`
    );
    resolvedKeychainEntry = null;
    lastKeychainSweepAt = null;
    lastSweepFoundMidRefresh = false;
  }

  const nowMs = keychainClockNow();
  const withinRetryWindow =
    lastKeychainSweepAt !== null && nowMs - lastKeychainSweepAt < KEYCHAIN_SWEEP_RETRY_MS;
  if (withinRetryWindow || typeof ctx.secrets.listKeychainEntries !== "function") {
    // Skipping the sweep also skips recomputing the mid-refresh verdict, so a call that
    // lands inside the window carries forward whatever the last sweep found rather than
    // silently reverting to the plain "no usable login" wording until the next sweep.
    // The same goes for a timed-out verdict: without carrying it forward here, a poll
    // that lands between sweeps would fall back to the generic "no usable login" auth
    // error instead of the "over 60 minutes" one, which reports credentialsUnreadable
    // and wrongly clears authFailed for a login that is actually still dead.
    return {
      oauth: null,
      sawOauthBlock,
      loginPresentButMidRefresh: withinRetryWindow ? lastSweepFoundMidRefresh : false,
      midRefreshTimedOut: withinRetryWindow ? lastSweepMidRefreshTimedOut : false
    };
  }
  lastKeychainSweepAt = nowMs;

  let entries;
  try {
    entries = await ctx.secrets.listKeychainEntries(configured);
  } catch (err) {
    ctx.log?.("warn", `claude: could not list Keychain entries: ${err.message}`);
    return { oauth: null, sawOauthBlock, loginPresentButMidRefresh: false };
  }
  if (!entries?.length) return { oauth: null, sawOauthBlock, loginPresentButMidRefresh: false };

  let username = null;
  try {
    username = os.userInfo().username;
  } catch {
    /* not fatal: ranking just loses its best hint */
  }
  const candidates = rankKeychainCandidates(entries, configured, username);

  // Capped deliberately: reading an entry's secret can require Keychain approval, and a
  // sweep of dozens would be a wall of prompts rather than a diagnosis. The ranking above
  // is what makes a small cap safe, the real login sorts into the first few.
  ctx.log?.(
    "info",
    `claude: bare "${configured}" lookup has no token; trying ${Math.min(
      candidates.length,
      KEYCHAIN_SWEEP_LIMIT
    )} of ${candidates.length} matching entries by account`
  );
  // True only when the entry that is actually configured for this user (not a sibling
  // or an MCP-only shadow) carries a claudeAiOauth block with no accessToken yet. That
  // is what a login that exists but is mid refresh looks like from here, and it must
  // not be told apart from "no login at all" the way sawOauthBlock alone would.
  let loginPresentButMidRefresh = false;
  for (const cand of candidates.slice(0, KEYCHAIN_SWEEP_LIMIT)) {
    const { oauth, hadOauthBlock } = await readOauthEntry(ctx, cand.service, cand.account);
    sawOauthBlock = sawOauthBlock || hadOauthBlock;
    if (oauth) {
      resolvedKeychainEntry = cand;
      lastSweepFoundMidRefresh = false;
      lastSweepMidRefreshTimedOut = false;
      midRefreshFirstSeenAt = null;
      ctx.log?.(
        "info",
        `claude: using Keychain entry "${cand.service}" (account "${cand.account ?? "—"}")`
      );
      return { oauth, sawOauthBlock: true, loginPresentButMidRefresh: false };
    }
    if (hadOauthBlock && cand.service === configured && cand.account === username) {
      loginPresentButMidRefresh = true;
    }
  }
  lastSweepFoundMidRefresh = loginPresentButMidRefresh;

  // Bound how long a mid-refresh verdict may keep suppressing the real "sign-in
  // expired" alert. The clock starts the first time a streak is seen and only resets
  // when a usable login turns up (above), not on every sweep that reconfirms the
  // same stuck entry.
  let midRefreshTimedOut = false;
  if (loginPresentButMidRefresh) {
    if (midRefreshFirstSeenAt === null) {
      midRefreshFirstSeenAt = nowMs;
    }
    // Unconditional, not an else-if paired with the assignment above: a login that is
    // still stuck on this sweep must be checked against the bound every time, not only
    // on the sweep that first set the stamp. midRefreshFirstSeenAt is deliberately left
    // alone here (it resets only when a usable login turns up, see resolveOauth()'s two
    // success paths, or via the test hook), so a dead login stays over-bound on every
    // later sweep instead of getting a fresh KEYCHAIN_MID_REFRESH_MAX_MS grace period.
    if (nowMs - midRefreshFirstSeenAt >= KEYCHAIN_MID_REFRESH_MAX_MS) {
      midRefreshTimedOut = true;
      loginPresentButMidRefresh = false;
      lastSweepFoundMidRefresh = false;
    }
  }
  // Cache this sweep's timed-out verdict the same way lastSweepFoundMidRefresh caches
  // the mid-refresh one, for a call landing in the retry window to carry forward.
  lastSweepMidRefreshTimedOut = midRefreshTimedOut;

  if (loginPresentButMidRefresh) {
    ctx.log?.(
      "info",
      `claude: login entry present but mid refresh, will look again in ${
        KEYCHAIN_SWEEP_RETRY_MS / 60000
      } minutes`
    );
  } else if (midRefreshTimedOut) {
    ctx.log?.(
      "warn",
      `claude: login entry has carried no access token for over ${
        KEYCHAIN_MID_REFRESH_MAX_MS / 60000
      } minutes; Claude Code did not finish refreshing it`
    );
  } else {
    ctx.log?.(
      "warn",
      sawOauthBlock
        ? "claude: no Keychain entry holds a usable login: open Terminal, run claude, then type /login"
        : "claude: no Keychain entry contains a Claude login at all: Claude Code keeps it somewhere this app cannot read, so the official percentages are unavailable and the local snapshot is the source"
    );
  }
  return { oauth: null, sawOauthBlock, loginPresentButMidRefresh, midRefreshTimedOut };
}

async function collectLimitsViaOAuth(ctx) {
  const { oauth, sawOauthBlock, loginPresentButMidRefresh, midRefreshTimedOut } =
    await resolveOauth(ctx);

  if (!oauth) {
    // Three very different situations wear the same "no token" face, and telling them
    // apart is what keeps the app from crying wolf. A stored login that has expired is
    // Anthony's to fix with /login. No stored login *anywhere* means Claude Code has
    // simply moved its credentials out of reach (2.1.223's native install did exactly
    // that on this Mac), he is signed in perfectly well, and telling him to sign in
    // again would be nonsense. And a login entry that is present but caught mid refresh
    // (its claudeAiOauth block exists with no accessToken yet) is not broken either, it
    // just needs the sweep to look again in a few minutes, unless it has now done that
    // for over KEYCHAIN_MID_REFRESH_MAX_MS, in which case it is treated as a real
    // failure again (see resolveOauth()).
    if (loginPresentButMidRefresh) {
      // ProviderError's constructor only recognizes retryAfterSec and
      // credentialsUnreadable in its opts today, so the distinguishing detail is also
      // set directly on the instance (matching how credentialsUnreadable is read
      // downstream) rather than editing that shared class from this lane.
      const err = new ProviderError(
        "auth",
        "Claude Code login entry present but mid refresh; waiting for a fresh access token",
        { loginPresentButMidRefresh: true }
      );
      err.loginPresentButMidRefresh = true;
      throw err;
    }
    if (midRefreshTimedOut) {
      throw new ProviderError(
        "auth",
        `login entry has carried no access token for over ${
          KEYCHAIN_MID_REFRESH_MAX_MS / 60000
        } minutes; Claude Code did not finish refreshing it`
      );
    }
    throw sawOauthBlock
      ? new ProviderError("auth", "no Claude Code OAuth access token found in Keychain")
      : new ProviderError(
          "auth",
          "Claude Code does not keep its login in a Keychain entry this app can read; using the local snapshot instead",
          { credentialsUnreadable: true }
        );
  }

  const accessToken = oauth.accessToken;
  const expiresAt = oauth.expiresAt;

  if (typeof expiresAt === "number" && expiresAt < Date.now()) {
    // Whatever entry we settled on has gone stale; let the next poll look again.
    resolvedKeychainEntry = null;
    lastKeychainSweepAt = null;
    throw new ProviderError("auth", "token expired; waiting for Claude Code to refresh it");
  }

  const version = await getClaudeCodeVersion();

  let res;
  try {
    res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
        // MANDATORY: without a claude-code UA the request lands in an aggressively
        // rate-limited bucket and 429s persistently (see docs/DATA-SOURCES.md).
        "User-Agent": `claude-code/${version}`,
      },
    });
  } catch (err) {
    throw new ProviderError("network", `failed to reach Claude usage endpoint: ${err.message}`);
  }

  if (res.status === 401 || res.status === 403) {
    throw new ProviderError(
      "auth",
      `Claude usage endpoint returned HTTP ${res.status} (token likely expired)`
    );
  }
  if (res.status === 429) {
    const retryAfterHeader = res.headers?.get?.("retry-after");
    const parsed = Number.parseInt(retryAfterHeader, 10);
    throw new ProviderError("rate_limited", "Claude usage endpoint rate-limited us (429)", {
      retryAfterSec: Number.isFinite(parsed) && parsed > 0 ? parsed : 300,
    });
  }
  if (!res.ok) {
    throw new ProviderError("network", `Claude usage endpoint returned HTTP ${res.status}`);
  }

  let body;
  try {
    body = await res.json();
  } catch (err) {
    throw new ProviderError("format", `Claude usage endpoint returned non-JSON body: ${err.message}`);
  }

  // Keep the legacy named buckets for older OAuth responses, then let the explicit
  // `limits` array override them when both shapes are present. The Map also prevents a
  // duplicate row when the endpoint reports the same official window in both places.
  const windowsByKey = new Map();
  for (const [key, label] of Object.entries(LIMIT_BUCKETS)) {
    const window = parseLegacyLimitBucket(key, label, body?.[key]);
    if (window) windowsByKey.set(key, window);
  }

  if (Array.isArray(body?.limits)) {
    for (const entry of body.limits) {
      const window = parseCurrentLimitEntry(entry);
      if (window) windowsByKey.set(window.key, window);
    }
  }

  return {
    windows: [...windowsByKey.values()],
    meta: { plan: "max", extraUsage: body?.extra_usage ?? null },
    source: "oauth_api",
  };
}

/**
 * Reads the snapshot scripts/claude-statusline.js writes on every Claude Code statusline
 * render. Used only when the OAuth endpoint is unreachable because the Keychain token is
 * expired (this daemon is never allowed to refresh it itself).
 */
async function tryStatuslineFallback(ctx, authError) {
  const filePath = resolveStatuslineFilePath(ctx);

  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return null; // no snapshot on disk yet - no fallback available
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    ctx.log?.("warn", `claude: statusline snapshot is not valid JSON: ${err.message}`);
    return null;
  }

  const rl = data?.rate_limits;
  if (!rl || typeof rl !== "object") return null;

  const windows = [];
  const bucketCapturedAt = {};
  let maxCapturedMs = NaN;

  for (const [key, label] of Object.entries(STATUSLINE_BUCKETS)) {
    const bucket = rl[key];
    if (!bucket || typeof bucket !== "object") continue;
    const utilization =
      typeof bucket.used_percentage === "number"
        ? bucket.used_percentage
        : typeof bucket.utilization === "number"
        ? bucket.utilization
        : null;
    if (utilization == null) continue;

    // Each bucket carries its own capturedAt (per-bucket, from the merge-preserving
    // statusline writer); older snapshot files (pre-merge) only have the top-level one.
    const capturedAtIso = typeof bucket.capturedAt === "string" ? bucket.capturedAt : data.capturedAt ?? null;

    let resetsAt = null;
    if (typeof bucket.resets_at === "number" || typeof bucket.resets_at === "string") {
      if (isFabricatedReset(bucket.resets_at, capturedAtIso)) {
        resetsAt = null; // fabricated by the desktop app; keep utilization, drop the fake reset
      } else if (typeof bucket.resets_at === "number") {
        resetsAt = new Date(bucket.resets_at * 1000).toISOString();
      } else {
        resetsAt = bucket.resets_at;
      }
    }

    windows.push({ key, label, utilization, resetsAt });

    if (capturedAtIso) {
      bucketCapturedAt[key] = capturedAtIso;
      const ms = Date.parse(capturedAtIso);
      if (Number.isFinite(ms) && (!Number.isFinite(maxCapturedMs) || ms > maxCapturedMs)) {
        maxCapturedMs = ms;
      }
    }
  }

  if (windows.length === 0) return null;

  const capturedAt = Number.isFinite(maxCapturedMs) ? new Date(maxCapturedMs).toISOString() : data.capturedAt ?? null;

  // We only reach this function because the OAuth read just failed, so the failure is
  // observed fact. data/claude-auth-state.json (written by scripts/refresh-claude-auth.sh)
  // can sharpen the message, and can vouch for the session ONLY while it is fresh — a
  // token that expired minutes before a scheduled renewal is not worth waking Anthony for.
  //
  // It must never do more than that. On 2026-08-06 that file was stuck at
  // authenticated:true from 11 hours earlier (the refresh script had been skipping every
  // cycle), and because a stale `true` silenced authFailed, the "sign in again" dialog
  // never fired while the dashboard quietly served frozen numbers all morning.
  const credentialsUnreadable = Boolean(authError?.credentialsUnreadable);
  // A login entry that is present but caught mid refresh is not a broken sign-in either,
  // it just needs the sweep to look again in a few minutes (see resolveOauth()). Keeping
  // authFailed false here is what keeps status-writer.js from telling Anthony to run
  // claude, then /login, for a sign-in that was never broken. This is only the immediate
  // live-read guess, though: the state-file check below is an independent, authoritative
  // signal and is allowed to override it.
  let loginPresentButMidRefresh = Boolean(authError?.loginPresentButMidRefresh);
  let authFailed = Boolean(authError) && !credentialsUnreadable && !loginPresentButMidRefresh;
  let authErrorMsg = authError?.message || null;
  const trustMinutes = Number.isFinite(ctx.config?.providers?.claude?.authStateTrustMinutes)
    ? ctx.config.providers.claude.authStateTrustMinutes
    : DEFAULT_AUTH_STATE_TRUST_MINUTES;
  const authStatePath = path.join(path.dirname(filePath), "claude-auth-state.json");
  try {
    const rawState = await readFile(authStatePath, "utf8");
    const st = JSON.parse(rawState);
    if (st && st.authenticated === false) {
      // When we already know there is no stored login to expire, an older run's verdict
      // ("sign-in expired — run /login") is not just unhelpful, it is wrong. Keep our own
      // message so nothing downstream repeats it.
      //
      // This state file is written every 4 hours by scripts/refresh-claude-auth.sh and is
      // an independent, authoritative signal: it can catch a login that is really dead
      // (a spent refresh token whose replacement was never written, the 2026-08-04 outage
      // shape) even during the window where the live Keychain read alone would guess "mid
      // refresh". So it wins over that live-read guess: only credentialsUnreadable (this
      // app cannot even read the Keychain, so nothing it infers is trustworthy) still
      // holds it back. Clearing loginPresentButMidRefresh here too, not just setting
      // authFailed, matters because status-writer.js checks that flag before authFailed
      // and would otherwise keep showing the neutral "waiting to refresh" wording over
      // top of a login this authoritative source says is actually gone.
      if (!credentialsUnreadable) {
        authFailed = true;
        loginPresentButMidRefresh = false;
        if (st.reason) authErrorMsg = st.reason;
      }
    } else if (st && st.authenticated === true) {
      const checkedMs = Date.parse(st.checkedAt ?? st.updatedAt ?? "");
      const fresh =
        Number.isFinite(checkedMs) && Date.now() - checkedMs <= trustMinutes * 60 * 1000;
      if (fresh) authFailed = false;
      else if (authFailed) {
        ctx.log?.(
          "warn",
          `claude: sign-in state file says authenticated but was last checked ${
            st.checkedAt ?? st.updatedAt ?? "never"
          } — too old to trust, treating the live auth failure as real`
        );
      }
    }
  } catch {
    // No state file: the live auth error stands on its own.
  }

  return {
    windows,
    // capturedAt lets the caller decide staleness; we never refuse to return old data here.
    meta: {
      plan: "max",
      extraUsage: null,
      capturedAt,
      bucketCapturedAt,
      authFailed,
      authError: authErrorMsg,
      credentialsUnreadable,
      loginPresentButMidRefresh,
    },
    source: "statusline_file",
  };
}

function parseLegacyLimitBucket(key, label, bucket) {
  const utilization =
    typeof bucket === "number"
      ? bucket
      : bucket && typeof bucket === "object"
      ? bucket.utilization ?? bucket.percent
      : null;
  if (!isValidUtilization(utilization)) return null;

  return {
    key,
    label,
    utilization,
    resetsAt: normalizeResetAt(bucket && typeof bucket === "object" ? bucket.resets_at ?? bucket.reset_at : null),
  };
}

/**
 * Maps one entry from the OAuth endpoint's current `limits` array. The endpoint has both
 * account-wide entries and model-scoped weekly entries; only those documented categories
 * are accepted. Unknown kinds are intentionally ignored. `is_active` is not a validity
 * flag: live account-wide session/weekly entries may report it as false and remain valid.
 */
function parseCurrentLimitEntry(entry) {
  if (!entry || typeof entry !== "object") return null;

  const utilization = entry.percent ?? entry.utilization;
  if (!isValidUtilization(utilization)) return null;

  const kind = typeof entry.kind === "string" ? entry.kind : "";
  const group = typeof entry.group === "string" ? entry.group : "";
  const resetsAt = normalizeResetAt(entry.resets_at ?? entry.reset_at ?? entry.resetAt);

  if (kind === "session" && (!group || group === "session")) {
    return { key: "five_hour", label: "5-hour", utilization, resetsAt };
  }

  if (kind === "weekly_all" && (!group || group === "weekly")) {
    return { key: "seven_day", label: "Weekly", utilization, resetsAt };
  }

  if (kind !== "weekly_scoped" || (group && group !== "weekly")) return null;
  const modelLimit = modelScopedLimit(entry.scope?.model);
  if (!modelLimit) return null;

  return { ...modelLimit, utilization, resetsAt };
}

function modelScopedLimit(model) {
  if (!model || typeof model !== "object") return null;

  // Prefer the provider's friendly display name. The id fallback covers older responses
  // that omit it, but still goes through the same closed vocabulary below.
  const candidates = [model.display_name, model.id].filter(
    (value) => typeof value === "string" && value.trim()
  );
  for (const candidate of candidates) {
    const normalized = candidate.trim().toLowerCase().replace(/[_-]+/g, " ");
    const match = MODEL_SCOPED_LIMITS.find((definition) =>
      definition.names.some(
        (name) => normalized === name || normalized.includes(` ${name}`) || normalized.startsWith(`${name} `)
      )
    );
    if (match) return { key: match.key, label: match.label };
  }
  return null;
}

function isValidUtilization(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function normalizeResetAt(value) {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;

  // OAuth responses use epoch seconds when they return a number. Accept milliseconds too
  // for old fixtures and tolerate either without leaking a non-ISO value downstream.
  const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function resolveStatuslineFilePath(ctx) {
  if (ctx.config?.claudeStatuslineFile) return ctx.config.claudeStatuslineFile;

  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const configuredDataDir = ctx.config?.dataDir;
  const dataDir = configuredDataDir
    ? path.isAbsolute(configuredDataDir)
      ? configuredDataDir
      : path.join(projectRoot, configuredDataDir)
    : path.join(projectRoot, "data");

  return path.join(dataDir, "claude-ratelimits.json");
}

async function getClaudeCodeVersion() {
  try {
    const raw = await readFile(path.join(os.homedir(), ".claude.json"), "utf8");
    const data = JSON.parse(raw);
    if (typeof data.lastOnboardingVersion === "string" && data.lastOnboardingVersion) {
      return data.lastOnboardingVersion;
    }
  } catch {
    // fall through to the pinned default
  }
  return "2.0.0";
}

// ---------------------------------------------------------------------------------------
// Events: per-model / per-project token detail measured locally from Claude Code's own
// transcript files.
// ---------------------------------------------------------------------------------------

/**
 * Scans ~/.claude/projects/*\/*.jsonl (top-level session transcripts) and
 * ~/.claude/projects/*\/*\/subagents/agent-*.jsonl (subagent transcripts), emitting one
 * UsageEvent per `"type":"assistant"` line that carries `message.usage`.
 *
 * @param {object} ctx
 * @param {{get(path: string): any, save(path: string, cursor: any): void}} cursorStore
 * @returns {Promise<{events: object[], cursors: Record<string, any>}>}
 */
export async function collectEvents(ctx, cursorStore, options = {}) {
  const claudeDir = ctx.config?.claudeDir ?? path.join(os.homedir(), ".claude");
  const projectsDir = path.join(claudeDir, "projects");
  const homeDir = ctx.config?.homeDir ?? os.homedir();

  const files = await enumerateClaudeFiles(projectsDir);
  const events = [];
  const turnMetrics = [];
  const cursors = {};
  const fullScan = Boolean(options.fullScan);
  /** @type {Record<string, EnrichAcc>} accumulated session enrichment for this batch */
  const meta = {};
  // A cold start checks every transcript path against its cursor. Yield between
  // files too, not only between parsed lines, so HTTP and timers stay responsive
  // while the local DB cache warms.
  const maybeYield = makeLoopYielder(25);

  for (const file of files) {
    await maybeYield();
    let stats;
    try {
      stats = await stat(file.path);
    } catch (err) {
      ctx.log?.("warn", `claude: could not stat ${path.basename(file.path)}: ${err.message}`);
      continue;
    }

    // PERF: the jsonl-cursor module's own cursor already carries {mtime, bytesRead}; skip
    // the read entirely when neither has moved since last time (nothing new to ingest).
    const persistedCursor = cursorStore.get(file.path) ?? null;
    const prevCursor = fullScan ? null : persistedCursor;
    if (
      !fullScan &&
      prevCursor &&
      typeof prevCursor.bytesRead === "number" &&
      prevCursor.mtime === stats.mtime.toISOString() &&
      prevCursor.bytesRead === stats.size
    ) {
      continue;
    }

    let result;
    try {
      result = await readNewLines(file.path, prevCursor);
    } catch (err) {
      ctx.log?.("warn", `claude: failed reading ${path.basename(file.path)}: ${err.message}`);
      continue;
    }

    for (const { lineNo, text } of result.lines ?? []) {
      await maybeYield(); // keep the daemon's HTTP server responsive during big batches
      if (!text || !text.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        parseErrorCount++;
        continue;
      }

      const sessionId = file.isSubagent
        ? file.parentSessionId
        : obj.sessionId || path.basename(file.path, ".jsonl");
      const project = deriveProject(obj.cwd, file.projectDirName, homeDir);

      // Session-feature enrichment (tool calls, files edited, subagents, first
      // prompt). Accumulated from EVERY new line — not just assistant-usage lines
      // — so files_edited/first_prompt come from the same incremental read.
      accumulateEnrichment(meta, obj, {
        sessionId,
        isSubagent: file.isSubagent,
        agentId: file.isSubagent ? path.basename(file.path) : null,
      });

      const event = parseAssistantLine(obj, {
        isSubagent: file.isSubagent ? 1 : 0,
        sessionId,
        project,
        lineNo,
      });
      if (event) {
        events.push(event);
        const metric = parseTurnMetric(obj, event);
        if (metric) turnMetrics.push(metric);
      }
    }

    cursorStore.save(file.path, result.cursor ?? null);
    cursors[file.path] = result.cursor ?? null;
  }

  return { events, turnMetrics, cursors, sessionMeta: serializeMeta(meta) };
}

// ---------------------------------------------------------------------------------------
// Session-feature enrichment (Phase 4 advisor). See collector/providers/INTERFACE.md.
// These helpers are exported so a one-time re-enrichment pass (collector/advisor/enrich.js)
// can reuse the EXACT same extraction logic over already-ingested transcripts.
// ---------------------------------------------------------------------------------------

/**
 * @typedef {Object} EnrichAcc
 * @property {number} toolCalls        Count of tool_use blocks seen.
 * @property {Set<string>} files       Distinct file paths edited (Edit/Write/MultiEdit/NotebookEdit).
 * @property {Set<string>} subagentIds Distinct subagent transcript ids.
 * @property {string|null} firstPrompt Earliest real user prompt text (top-level only).
 * @property {string|null} firstPromptTs ISO ts of the chosen first prompt (for earliest-wins).
 */

const EDIT_TOOL_NAMES = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * Fold one parsed transcript line into a per-session enrichment accumulator.
 * Pure aside from mutating `meta`. Used by collectEvents (incremental) and by the
 * one-time re-enrichment pass (full scan) so both agree exactly.
 *
 * @param {Record<string, EnrichAcc>} meta   Accumulator keyed by sessionId.
 * @param {any} obj                          Parsed JSONL line.
 * @param {{sessionId:string, isSubagent:boolean, agentId:(string|null)}} fileInfo
 */
export function accumulateEnrichment(meta, obj, fileInfo) {
  if (!obj || typeof obj !== "object") return;
  const sid = fileInfo.sessionId;
  if (!sid) return;
  let acc = meta[sid];
  if (!acc) {
    acc = { toolCalls: 0, files: new Set(), subagentIds: new Set(), firstPrompt: null, firstPromptTs: null };
    meta[sid] = acc;
  }

  // Any line from a subagent transcript proves that subagent exists for the parent.
  if (fileInfo.isSubagent && fileInfo.agentId) acc.subagentIds.add(fileInfo.agentId);

  if (obj.type === "assistant") {
    const content = obj.message?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || block.type !== "tool_use") continue;
        acc.toolCalls += 1;
        if (EDIT_TOOL_NAMES.has(block.name)) {
          const p = block.input?.file_path ?? block.input?.notebook_path;
          if (typeof p === "string" && p) acc.files.add(p);
        }
      }
    }
    return;
  }

  // First real user prompt — only from the top-level transcript (subagent
  // delegation prompts must not overwrite the human's opening message).
  if (obj.type === "user" && !fileInfo.isSubagent) {
    const text = extractUserPrompt(obj);
    if (!text) return;
    const ts = typeof obj.timestamp === "string" ? obj.timestamp : null;
    const earlier =
      acc.firstPrompt == null ||
      (ts != null && (acc.firstPromptTs == null || ts < acc.firstPromptTs));
    if (earlier) {
      acc.firstPrompt = text;
      acc.firstPromptTs = ts;
    }
  }
}

/**
 * Extract a clean, human first-prompt string from a user transcript line, or null.
 * Handles string content and text-block arrays; drops tool_result blocks and strips
 * system-reminder / slash-command wrapper markup; truncates to ~500 chars.
 * @param {any} obj
 * @returns {string|null}
 */
export function extractUserPrompt(obj) {
  const c = obj?.message?.content;
  let text = "";
  if (typeof c === "string") {
    text = c;
  } else if (Array.isArray(c)) {
    const parts = [];
    for (const b of c) {
      // tool_result / image / anything non-text is machine content, not a prompt.
      if (b && b.type === "text" && typeof b.text === "string") parts.push(b.text);
    }
    text = parts.join("\n");
  }
  if (!text) return null;

  // Automated runs open with a machine wrapper like <scheduled-task name="...">;
  // show them as a readable title instead of raw markup.
  const sched = /<scheduled-task\s[^>]*\bname="([^"]+)"/.exec(text);
  if (sched) return `Scheduled task: ${sched[1]}`;

  text = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, " ")
    .replace(/<command-[a-z-]+>[\s\S]*?<\/command-[a-z-]+>/g, " ")
    .replace(/<local-command-[a-z-]+>[\s\S]*?<\/local-command-[a-z-]+>/g, " ")
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.startsWith("Caveat:")) return null;

  return text.length > 500 ? text.slice(0, 499).trimEnd() + "…" : text;
}

/**
 * Convert an enrichment accumulator (Sets) into JSON-friendly arrays for transport
 * to the DB layer.
 * @param {Record<string, EnrichAcc>} meta
 * @returns {Record<string, {toolCalls:number, files:string[], subagentIds:string[], firstPrompt:(string|null)}>}
 */
export function serializeMeta(meta) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [sid, acc] of Object.entries(meta || {})) {
    out[sid] = {
      toolCalls: acc.toolCalls || 0,
      files: [...acc.files],
      subagentIds: [...acc.subagentIds],
      firstPrompt: acc.firstPrompt ?? null,
    };
  }
  return out;
}

/**
 * Pure, side-effect-free line parser (exported for tests). Converts one already-parsed
 * JSONL object into a UsageEvent, or null if the line isn't a usable assistant-usage line.
 *
 * @param {object} obj - parsed JSON of one transcript line
 * @param {{isSubagent?: 0|1, sessionId?: string, project?: string, lineNo?: number}} [opts]
 * @returns {object|null}
 */
export function parseAssistantLine(obj, { isSubagent = 0, sessionId, project, lineNo } = {}) {
  if (!obj || typeof obj !== "object" || obj.type !== "assistant") return null;

  const message = obj.message;
  const usage = message?.usage;
  if (!usage || typeof usage !== "object") {
    parseErrorCount++;
    return null;
  }

  const ts = typeof obj.timestamp === "string" ? obj.timestamp : null;
  if (!ts) {
    parseErrorCount++;
    return null;
  }

  // Dedupe key: line-level requestId, then message.id, then a synthetic fallback. The
  // spec's documented fallback is `${sessionId}:${lineNo}`; when this pure helper is
  // called directly (tests) without a lineNo, we fall back further to the line's own
  // uuid so the key is still unique.
  const requestId =
    obj.requestId || message?.id || `${sessionId ?? "unknown"}:${lineNo ?? obj.uuid ?? Date.now()}`;

  // Claude Code emits placeholder "<synthetic>" assistant lines that carry no real usage;
  // they would only add noise rows to per-model breakdowns.
  const modelId = obj.model || message?.model || "unknown";
  if (modelId === "<synthetic>") return null;

  return {
    provider: "claude",
    sessionId: sessionId ?? obj.sessionId ?? "unknown",
    project: project ?? "unknown",
    model: modelId,
    ts,
    requestId,
    input: num(usage.input_tokens),
    output: num(usage.output_tokens),
    cacheCreation: num(usage.cache_creation_input_tokens),
    cacheRead: num(usage.cache_read_input_tokens),
    cacheCreation1h: num(usage.cache_creation?.ephemeral_1h_input_tokens),
    cacheCreation5m: num(usage.cache_creation?.ephemeral_5m_input_tokens),
    webSearch: num(usage.server_tool_use?.web_search_requests),
    webFetch: num(usage.server_tool_use?.web_fetch_requests),
    reasoningOutput: 0, // Codex-only field
    isSubagent: isSubagent ? 1 : 0,
  };
}

/**
 * Extract the performance fields Claude records alongside an assistant usage
 * message. Claude's transcript currently provides effort and a native speed
 * mode, but not numeric duration or first-token timing.
 * @param {any} obj
 * @param {Record<string, any>} event Parsed UsageEvent for the same line.
 * @returns {Record<string, any>|null}
 */
export function parseTurnMetric(obj, event) {
  if (!obj || obj.type !== 'assistant' || !event) return null;
  const usage = obj.message?.usage;
  if (!usage || typeof usage !== 'object') return null;
  const effort = typeof obj.effort === 'string' && obj.effort.trim()
    ? obj.effort
    : typeof usage.effort === 'string' && usage.effort.trim()
      ? usage.effort
      : null;
  const speedMode = typeof usage.speed === 'string' && usage.speed.trim()
    ? usage.speed
    : typeof usage.service_tier === 'string' && usage.service_tier.trim()
      ? usage.service_tier
      : null;
  return {
    provider: 'claude',
    turnId: event.requestId,
    sessionId: event.sessionId,
    project: event.project,
    model: event.model,
    effort,
    speedMode,
    startedAt: event.ts,
    completedAt: event.ts,
    durationMs: null,
    timeToFirstTokenMs: null,
    outputTokens: event.output,
    outputTokensPerSec: null,
    source: 'claude_transcript',
  };
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * Walks ~/.claude/projects looking for top-level session transcripts and
 * <project>/<session-uuid>/subagents/agent-*.jsonl files. Tries fs.promises.glob first
 * (available and warning-free on Node 24.18.0, verified during development); falls back
 * to a manual readdir walk if glob throws (e.g. an older Node without it).
 */
export async function enumerateClaudeFiles(projectsDir) {
  const topPattern = path.join(projectsDir, "*", "*.jsonl");
  const subPattern = path.join(projectsDir, "*", "*", "subagents", "agent-*.jsonl");

  const topFiles = await globSafe(topPattern);
  const subFiles = await globSafe(subPattern);

  if (topFiles !== null && subFiles !== null) {
    const files = [];
    for (const p of topFiles) {
      files.push({
        path: p,
        isSubagent: false,
        parentSessionId: null,
        projectDirName: path.basename(path.dirname(p)),
      });
    }
    for (const p of subFiles) {
      // .../<projectDirName>/<sessionUuid>/subagents/agent-*.jsonl
      const subagentsDir = path.dirname(p);
      const sessionDir = path.dirname(subagentsDir);
      const projectDir = path.dirname(sessionDir);
      files.push({
        path: p,
        isSubagent: true,
        parentSessionId: path.basename(sessionDir),
        projectDirName: path.basename(projectDir),
      });
    }
    return files;
  }

  return manualWalkClaudeFiles(projectsDir);
}

async function globSafe(pattern) {
  try {
    const out = [];
    for await (const f of glob(pattern)) out.push(f);
    return out;
  } catch {
    return null; // signal caller to use the manual-walk fallback
  }
}

async function manualWalkClaudeFiles(projectsDir) {
  const files = [];
  let projectDirs;
  try {
    projectDirs = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return files; // ~/.claude/projects doesn't exist yet - nothing to scan
  }

  for (const projectEntry of projectDirs) {
    if (!projectEntry.isDirectory()) continue;
    const projectDirName = projectEntry.name;
    const projectPath = path.join(projectsDir, projectDirName);

    let entries;
    try {
      entries = await readdir(projectPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push({
          path: path.join(projectPath, entry.name),
          isSubagent: false,
          parentSessionId: null,
          projectDirName,
        });
        continue;
      }
      if (!entry.isDirectory()) continue;

      const sessionUuid = entry.name;
      const subagentsDir = path.join(projectPath, sessionUuid, "subagents");
      let subEntries;
      try {
        subEntries = await readdir(subagentsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const subEntry of subEntries) {
        if (subEntry.isFile() && /^agent-.*\.jsonl$/.test(subEntry.name)) {
          files.push({
            path: path.join(subagentsDir, subEntry.name),
            isSubagent: true,
            parentSessionId: sessionUuid,
            projectDirName,
          });
        }
      }
    }
  }

  return files;
}

function deriveProject(cwd, projectDirName, homeDir) {
  if (typeof cwd === "string" && cwd.trim()) {
    return path.basename(cwd);
  }
  return deslugProjectDir(projectDirName, homeDir);
}

/**
 * Claude Code slugs a session's cwd into its project directory name by replacing every
 * "/" with "-" (e.g. "/Users/anthony/Projects/ai-usage-dashboard" ->
 * "-Users-anthony-Projects-ai-usage-dashboard"). That's lossy: hyphens inside real path
 * segments are indistinguishable from slug separators, so a full reverse isn't possible.
 * Best effort, used only when a line has no `cwd` of its own:
 *   1. Strip the home-directory prefix ("-Users-anthony").
 *   2. If what's left starts with "Projects-" (Anthony's project root), the remainder is
 *      almost certainly the actual project folder name — keep its internal hyphens intact
 *      rather than mangling them into slashes.
 *   3. Otherwise, return what's left as-is (still may contain stray separator hyphens).
 */
function deslugProjectDir(dirName, homeDir) {
  if (!dirName) return "unknown";
  const homeParts = String(homeDir || "").split("/").filter(Boolean);
  const homeSlug = homeParts.length ? `-${homeParts.join("-")}` : null;

  let rest = homeSlug && dirName.startsWith(homeSlug) ? dirName.slice(homeSlug.length) : dirName;
  rest = rest.replace(/^-+/, "");
  if (!rest) return dirName;

  const projectsPrefix = "Projects-";
  if (rest.startsWith(projectsPrefix)) {
    return rest.slice(projectsPrefix.length);
  }
  return rest;
}
