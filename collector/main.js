#!/usr/bin/env node
// @ts-check
/**
 * Collector daemon entry point.
 *
 * Usage:
 *   node collector/main.js            run forever (scheduler + HTTP server)
 *   node collector/main.js --once     one collect round, write status.json, print it, exit 0
 *   node collector/main.js --rebuild  rebuild daily_rollups from usage_events, exit 0
 *   node collector/main.js --backfill replay local transcripts for model labels/metrics, exit 0
 *
 * This process is meant to run unattended for months under launchd. Every
 * tick is guarded so a single provider hiccup never takes the daemon down.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import {
  openDb,
  upsertEvents,
  upsertTurnMetrics,
  recordSnapshots,
  recordAntigravityQuotaSample,
  saveCursor,
  getMeta,
  setMeta,
  applyEnrichment,
} from './lib/db.js';
import { applyEvents, rebuildAll } from './lib/rollups.js';
import { ProviderError } from './lib/provider-error.js';
import { buildStatus, writeStatus, isExpiredWindow } from './lib/status-writer.js';
import { startServer } from './lib/http-server.js';
import { parseKeychainDump } from './lib/keychain-dump.js';
import { sweepStaleTempFiles } from './lib/fs-atomic.js';
import { checkAndNotify, checkResetNotifications, checkAuthNotifications } from './lib/notify.js';
import { maybeKickstartRefresh } from './lib/claude-auto-refresh.js';
import * as claudeProvider from './providers/claude.js';
import * as codexProvider from './providers/codex.js';
import * as copilotProvider from './providers/copilot.js';
import * as geminiProvider from './providers/gemini.js';
import * as antigravityProvider from './providers/antigravity.js';
import { classifyNewSessions } from './advisor/classify.js';
import { reenrichClaudeSessions } from './advisor/enrich.js';
import { generateWeeklyReport, currentWeekStart, getWeeklyReport } from './advisor/weekly-report.js';

// ---------------------------------------------------------------------------
// Paths / config
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const configPath = path.join(PROJECT_ROOT, 'config', 'config.json');
/** @type {any} */
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const dataDir = path.isAbsolute(config.dataDir)
  ? config.dataDir
  : path.join(PROJECT_ROOT, config.dataDir || 'data');
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, 'usage.db');
const logPath = path.join(dataDir, 'collector.log');

// ---------------------------------------------------------------------------
// Logging (never logs secrets)
// ---------------------------------------------------------------------------

const MAX_LOG_BYTES = 5 * 1024 * 1024;

function rotateLogIfNeeded() {
  try {
    const st = fs.statSync(logPath);
    if (st.size > MAX_LOG_BYTES) {
      const rotated = `${logPath}.1`;
      try {
        fs.rmSync(rotated, { force: true });
      } catch {
        // best effort
      }
      fs.renameSync(logPath, rotated);
    }
  } catch (err) {
    if (err && /** @type {any} */ (err).code !== 'ENOENT') {
      // Best effort: logging must never crash the daemon, but say why rotation failed.
      try {
        process.stderr.write(`${new Date().toISOString()} [warn] log rotation failed: ${/** @type {any} */ (err).code || /** @type {any} */ (err).message}\n`);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * @param {"info"|"warn"|"error"} level
 * @param {string} msg
 */
function log(level, msg) {
  const line = `${new Date().toISOString()} [${level}] ${msg}`;
  try {
    process.stderr.write(line + '\n');
  } catch {
    // ignore
  }
  try {
    rotateLogIfNeeded();
    fs.appendFileSync(logPath, line + '\n');
  } catch {
    // never let logging crash the daemon
  }
}

process.on('unhandledRejection', (err) => {
  log('error', `unhandledRejection: ${(err && /** @type {any} */ (err).stack) || err}`);
});
process.on('uncaughtException', (err) => {
  log('error', `uncaughtException: ${(err && /** @type {any} */ (err).stack) || err}`);
});

// ---------------------------------------------------------------------------
// Provider ctx (secrets read at call time only, never persisted/logged)
// ---------------------------------------------------------------------------

/**
 * Async so a slow Keychain lookup can never freeze the event loop (which would
 * stall the HTTP server and every timer in this process).
 *
 * `account` matters: a service name does NOT identify one entry. On 2026-08-05 an MCP
 * OAuth flow created a SECOND "Claude Code-credentials" item under account "unknown"
 * holding only mcpOAuth, alongside the real login under account "anthony". Looking up by
 * -s alone returns whichever the Keychain happens to hand back first — it returned the
 * MCP-only one, and the dashboard concluded the login had vanished. Always pass the
 * account when one is known.
 *
 * @param {string} service
 * @param {string} [account]
 * @returns {Promise<string>}
 */
async function readKeychain(service, account) {
  const args = ['find-generic-password', '-s', service];
  if (typeof account === 'string' && account !== '') args.push('-a', account);
  args.push('-w');
  const { stdout } = await execFileAsync('security', args, { encoding: 'utf8' });
  return stdout.trim();
}

/**
 * Every generic-password entry whose service name starts with `prefix`, as
 * `{ service, account }` pairs.
 *
 * Pairs, not bare service names: the service name is not unique. Claude Code keeps
 * per-profile entries suffixed with a hash, AND more than one account can sit under a
 * single service name — which is exactly how the real login got shadowed by an MCP-only
 * entry sharing the name "Claude Code-credentials". Collapsing to a Set of names (what
 * this used to return) made the duplicate invisible to the caller.
 *
 * `dump-keychain` without -d returns ATTRIBUTES ONLY: no secret is read, so it cannot
 * raise a Keychain access prompt. Nothing but service and account names leaves here.
 *
 * @param {string} prefix
 * @returns {Promise<Array<{ service: string, account: string|null }>>}
 */
async function listKeychainEntries(prefix) {
  const { stdout } = await execFileAsync('security', ['dump-keychain'], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  return parseKeychainDump(stdout, prefix);
}

/**
 * @param {string} p
 * @returns {string}
 */
function readFile(p) {
  return fs.readFileSync(p, 'utf8');
}

const ctx = {
  config,
  log,
  secrets: { readKeychain, listKeychainEntries, readFile },
};

// ---------------------------------------------------------------------------
// Provider registry. gemini is registered but only polled when enabled in
// config.json (currently disabled — no verified quota fetch / creds).
// ---------------------------------------------------------------------------

const PROVIDERS = {
  copilot: copilotProvider,
  claude: claudeProvider,
  codex: codexProvider,
  gemini: geminiProvider,
  antigravity: antigravityProvider,
};

const enabledProviders = Object.keys(PROVIDERS).filter(
  (name) => config.providers && config.providers[name] && config.providers[name].enabled
);

// ---------------------------------------------------------------------------
// In-memory provider state
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} ProviderRuntimeState
 * @property {boolean} ok
 * @property {boolean} stale
 * @property {string|null} lastSuccessAt
 * @property {Array<object>} windows
 * @property {object} meta
 * @property {string|null} source
 * @property {string|null} error
 * @property {number} parseErrors
 * @property {number} backoffUntil   epoch ms; skip limits polling until this passes
 * @property {number} backoffMs      current backoff duration, doubled on repeat rate-limits
 * @property {boolean} inFlightLimits
 * @property {boolean} inFlightEvents
 */

/** @type {Record<string, ProviderRuntimeState>} */
const providerStates = {};
for (const name of enabledProviders) {
  providerStates[name] = {
    ok: false,
    stale: true,
    lastSuccessAt: null,
    windows: [],
    meta: {},
    source: null,
    error: null,
    parseErrors: 0,
    backoffUntil: 0,
    backoffMs: 0,
    inFlightLimits: false,
    inFlightEvents: false,
  };
}

// A cold launch checks every Claude/Codex transcript path. Reading the cursor
// and its line-count metadata with two SQLite statements per file made that
// first pass unnecessarily slow, so keep the small cursor index in memory for
// the daemon lifetime and persist changes through the existing db helper.
const cursorCache = new Map();
let cursorCacheLoaded = false;

function loadCursorCache() {
  if (cursorCacheLoaded) return;
  const lineCounts = new Map();
  for (const row of db.prepare('SELECT key, value FROM meta').all()) {
    if (typeof row.key === 'string' && row.key.startsWith('lineCount:')) {
      lineCounts.set(row.key.slice('lineCount:'.length), Number(row.value) || 0);
    }
  }
  for (const row of db.prepare('SELECT path, inode, bytes_read, mtime FROM file_cursors').all()) {
    cursorCache.set(row.path, {
      inode: row.inode == null ? null : Number(row.inode),
      bytesRead: Number(row.bytes_read) || 0,
      mtime: row.mtime == null ? null : String(row.mtime),
      lineCount: lineCounts.get(row.path) || 0,
    });
  }
  cursorCacheLoaded = true;
}

const cursorStore = {
  get: (/** @type {string} */ p) => {
    loadCursorCache();
    const cursor = cursorCache.get(p);
    return cursor ? { ...cursor } : null;
  },
  save: (/** @type {string} */ p, /** @type {any} */ c) => {
    loadCursorCache();
    cursorCache.set(p, c ? { ...c } : null);
    saveCursor(db, p, c);
  },
};

/**
 * @param {string} name
 * @returns {number} the provider's limits-poll interval in seconds
 */
function limitsIntervalSec(name) {
  if (name === 'copilot') return config.pollIntervals?.copilotLimitsSec || 600;
  if (name === 'claude') return config.pollIntervals.claudeLimitsSec;
  if (name === 'codex') return config.pollIntervals.codexLimitsSec;
  if (name === 'gemini') return config.pollIntervals.geminiLimitsSec || 180;
  if (name === 'antigravity') return config.pollIntervals?.antigravityLimitsSec || 60;
  return 180;
}

/** @param {string} name */
function computeStaleness(name) {
  const state = providerStates[name];
  if (!state.lastSuccessAt) {
    state.stale = true;
    return;
  }
  const ageMs = Date.now() - new Date(state.lastSuccessAt).getTime();
  // Snapshot-based sources only advance while their app is in use, so each provider
  // may declare a wider staleness horizon (staleAfterMin) than 3 poll intervals.
  const staleAfterMin = (config.providers[name] && config.providers[name].staleAfterMin) || 0;
  const horizonMs = Math.max(3 * limitsIntervalSec(name) * 1000, staleAfterMin * 60 * 1000);
  state.stale = ageMs > horizonMs;
}

// Tracks the last time we asked launchd to run the Claude refresh agent, so a
// revoked login can't make every auth-failed poll spawn a refresh (see the
// cooldown in collector/lib/claude-auto-refresh.js). Epoch ms, or null.
/** @type {number|null} */
let lastClaudeRefreshKickstartAt = null;

/**
 * Ask launchd to renew Claude's OAuth token. Cooldown-guarded inside
 * maybeKickstartRefresh so a truly revoked login can't loop, and wrapped so a
 * kickstart failure can never break collection.
 *
 * Called from BOTH auth paths: a thrown auth error, and the quieter case where
 * the OAuth call failed but a statusline snapshot answered in its place. The
 * second path used to skip this entirely, so an expired token was never
 * self-healed as long as a snapshot file existed — which is always.
 */
function kickstartClaudeRefresh() {
  try {
    const now = Date.now();
    const attempted = maybeKickstartRefresh({
      config,
      lastKickstartAt: lastClaudeRefreshKickstartAt,
      now,
      uid: typeof process.getuid === 'function' ? process.getuid() : 0,
      log,
    });
    if (attempted) lastClaudeRefreshKickstartAt = now;
  } catch (kickErr) {
    log('warn', `claude auto-refresh kickstart error: ${(kickErr && /** @type {any} */ (kickErr).message) || kickErr}`);
  }
}

/**
 * @param {string} name
 * @param {unknown} err
 * @param {string} source  "limits" | "events" — for log context only
 */
function handleProviderError(name, err, source) {
  const state = providerStates[name];
  if (err instanceof ProviderError) {
    if (err.kind === 'auth') {
      state.stale = true;
      state.error = err.message;
      // ok is left as-is: existing data just goes stale, we never refresh tokens ourselves.
      if (name === 'claude' && source === 'limits') kickstartClaudeRefresh();
    } else if (err.kind === 'rate_limited') {
      const base = (err.retryAfterSec || 300) * 1000;
      state.backoffMs = state.backoffMs ? Math.min(state.backoffMs * 2, 30 * 60 * 1000) : base;
      state.backoffUntil = Date.now() + state.backoffMs;
      state.error = err.message;
    } else {
      state.error = err.message;
      computeStaleness(name);
    }
  } else {
    state.error = (err && /** @type {any} */ (err).message) || String(err);
    computeStaleness(name);
  }
  log('warn', `${name} ${source} error (${(err instanceof ProviderError && err.kind) || 'unknown'}): ${state.error}`);
}

let lastStatus = null;
let initialRoundInProgress = false;
try {
  // Serve the last known snapshot immediately while a cold-start database scan
  // finishes. The collector will replace it with a fresh snapshot below.
  lastStatus = JSON.parse(fs.readFileSync(path.join(dataDir, 'status.json'), 'utf8'));
} catch {
  // First run: the server will briefly return null until the first status build.
}

function refreshStatus() {
  const alerts = computeAlerts();
  const statusObj = buildStatus({ config, providerStates, db, alerts });
  lastStatus = statusObj;
  try {
    writeStatus(dataDir, statusObj);
  } catch (err) {
    log('error', `failed to write status.json: ${(err && /** @type {any} */ (err).message) || err}`);
  }
  // Fire Mac notifications for any new threshold crossings.
  try {
    checkAndNotify(db, alerts, providerStates, config, log);
  } catch (err) {
    log('warn', `notify check failed: ${(err && /** @type {any} */ (err).message) || err}`);
  }
  // Fire "limit has reset" notifications for providers that just freed up.
  try {
    checkResetNotifications(db, providerStates, config, log);
  } catch (err) {
    log('warn', `reset-notify check failed: ${(err && /** @type {any} */ (err).message) || err}`);
  }
  // Say so out loud when a provider's sign-in dies — otherwise the only symptom
  // is the numbers quietly going blank, which is how this went unnoticed for
  // twenty hours on 2026-08-04.
  try {
    checkAuthNotifications(db, providerStates, config, log);
  } catch (err) {
    log('warn', `auth-notify check failed: ${(err && /** @type {any} */ (err).message) || err}`);
  }
  return statusObj;
}

function computeAlerts() {
  const generatedAt = new Date().toISOString();
  const thresholds = (config.alertThresholds || []).slice().sort((a, b) => a - b);
  /** @type {Array<{provider:string, windowKey:string, threshold:number, firedAt:string}>} */
  const alerts = [];
  const now = new Date(generatedAt);
  for (const name of enabledProviders) {
    const state = providerStates[name];
    for (const w of state.windows || []) {
      // A window whose reset time has passed no longer describes current usage.
      if (isExpiredWindow(w, now)) continue;
      let highest = null;
      for (const t of thresholds) {
        if (typeof w.utilization === 'number' && w.utilization >= t) highest = t;
      }
      if (highest !== null) {
        alerts.push({ provider: name, windowKey: w.key, threshold: highest, firedAt: generatedAt });
      }
    }
  }
  return alerts;
}

/** @param {string} name */
/**
 * Credits movement in Antigravity's weekly pools to the model the IDE had selected.
 *
 * Antigravity reports no tokens, so this sampled comparison between consecutive polls is
 * the only per-model measurement it can offer. It runs only on the live RPC path, which is
 * the only source carrying both a weekly reading and a current selection; the cached vscdb
 * snapshot supplies neither, so a poll served from it simply records nothing.
 *
 * @param {ProviderState} state
 */
function attributeAntigravityQuota(state) {
  const pools = state.meta && state.meta.weeklyPools;
  if (!pools || typeof pools !== 'object') return;

  const selectedModel = (state.meta && state.meta.selectedModel) || null;
  const selectedModelPool = selectedModel ? antigravityProvider.poolForLabel(selectedModel) : null;
  const observedAt = state.lastSuccessAt || new Date().toISOString();

  for (const [pool, reading] of Object.entries(pools)) {
    if (!reading || !reading.resetsAt) continue;
    recordAntigravityQuotaSample(db, {
      pool,
      weekReset: reading.resetsAt,
      remaining: reading.remaining,
      selectedModel,
      selectedModelPool,
      observedAt,
    });
  }
}

async function collectProviderLimits(name) {
  const state = providerStates[name];
  if (state.inFlightLimits) return;
  if (state.backoffUntil && Date.now() < state.backoffUntil) return;
  state.inFlightLimits = true;
  try {
    const mod = PROVIDERS[name];
    const result = await mod.collectLimits(ctx);
    // The provider answered, but only by falling back to a local snapshot because
    // its token is unusable. That data is already going stale — heal the token now
    // instead of waiting for the next scheduled refresh. Unless there is no stored
    // token to heal: when Claude Code keeps its login out of reach entirely, running
    // the refresher every few minutes just burns a CLI call and fixes nothing.
    if (name === 'claude' && result.authRecoveryNeeded && !result.meta?.credentialsUnreadable) {
      kickstartClaudeRefresh();
    }
    state.windows = result.windows || [];
    state.meta = result.meta || {};
    state.source = result.source ?? null;
    state.ok = true;
    // A snapshot source reports its own notion of "captured at" here, which may or may not
    // equal wall-clock now: Claude's statusline file reports the file's own write time (that
    // moment, not "now", is the data's true freshness — a stale file IS stale data, since
    // Claude usage accrues continuously server-side). Antigravity's vscdb fallback instead
    // reports read-time as capturedAt, because its quota only advances while the IDE runs —
    // a closed IDE's last snapshot is still the true current state, not stale data (see
    // collector/providers/antigravity.js collectLimits; the file's real mtime is preserved
    // separately as meta.snapshotAt for honest "as of" display).
    const capturedAt = result.meta && result.meta.capturedAt;
    state.lastSuccessAt = capturedAt || new Date().toISOString();
    state.stale = false;
    computeStaleness(name);
    state.error = null;
    state.backoffUntil = 0;
    state.backoffMs = 0;
    try {
      recordSnapshots(db, name, state.windows, state.lastSuccessAt);
    } catch (err) {
      log('error', `${name}: recordSnapshots failed: ${(err && /** @type {any} */ (err).message) || err}`);
    }
    if (name === 'antigravity') {
      try {
        attributeAntigravityQuota(state);
      } catch (err) {
        log('error', `antigravity: quota attribution failed: ${(err && /** @type {any} */ (err).message) || err}`);
      }
    }
    if (!initialRoundInProgress) refreshStatus();
  } catch (err) {
    handleProviderError(name, err, 'limits');
  } finally {
    state.inFlightLimits = false;
  }
}

/** @param {string} name */
async function collectProviderEvents(name, options = {}) {
  const state = providerStates[name];
  if (state.inFlightEvents) return false;
  state.inFlightEvents = true;
  const mod = PROVIDERS[name];
  try {
    const { events, turnMetrics, sessionMeta } = await mod.collectEvents(ctx, cursorStore, options);
    if (turnMetrics && turnMetrics.length) {
      upsertTurnMetrics(db, turnMetrics);
    }
    if (events && events.length) {
      upsertEvents(db, events);
      applyEvents(db, events, config);
      // Enrich session features (tool calls, files edited, subagents, first prompt)
      // from the same batch the provider just read. Must run AFTER applyEvents so the
      // session rows exist, and BEFORE classify so verdicts see the enriched features.
      if (sessionMeta && Object.keys(sessionMeta).length) {
        try {
          applyEnrichment(db, sessionMeta);
        } catch (err) {
          log('warn', `advisor enrich failed: ${(err && /** @type {any} */ (err).message) || err}`);
        }
      }
      log('info', `${name}: ingested ${events.length} events`);
      // Re-classify exactly the sessions this batch touched, so a session that grew
      // gets a fresh verdict rather than being frozen at its first classification.
      try {
        const touched = new Set(events.map((e) => e.sessionId).filter(Boolean));
        const { classified } = classifyNewSessions(db, config, { sessionIds: touched });
        if (classified > 0) log('info', `advisor: classified ${classified} sessions`);
      } catch (err) {
        log('warn', `advisor classify failed: ${(err && /** @type {any} */ (err).message) || err}`);
      }
    }
    state.error = null;
    if (!initialRoundInProgress) refreshStatus();
    return true;
  } catch (err) {
    handleProviderError(name, err, 'events');
    return false;
  } finally {
    try {
      state.parseErrors = typeof mod.getParseErrors === 'function' ? mod.getParseErrors() : 0;
    } catch {
      // non-fatal
    }
    state.inFlightEvents = false;
  }
}

const TURN_METRICS_BACKFILL_KEY = 'turn_metrics_backfill_v1';

/**
 * Replays the source transcripts once with the richer parsers. This is
 * deliberately guarded by a DB meta key: it repairs existing model labels and
 * fills historical turn metrics without redoing the work on every launch.
 */
async function backfillHistoricalUsage() {
  if (getMeta(db, TURN_METRICS_BACKFILL_KEY) === '1') return;
  log('info', 'Backfilling model labels and turn metrics from local transcripts...');
  let complete = true;
  for (const name of enabledProviders) {
    log('info', `Backfill starting for ${name}...`);
    const ok = await collectProviderEvents(name, { fullScan: true });
    log('info', `Backfill ${name} ${ok ? 'complete' : 'failed'}.`);
    if (!ok) complete = false;
  }
  if (complete) {
    setMeta(db, TURN_METRICS_BACKFILL_KEY, '1');
    log('info', 'Historical model/turn-metric backfill complete.');
  } else {
    log('warn', 'Historical backfill was incomplete; it will retry on the next launch.');
  }
}

// ---------------------------------------------------------------------------
// DB + CLI entry
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const once = args.includes('--once');
const rebuild = args.includes('--rebuild');
const backfill = args.includes('--backfill');

const db = openDb(dbPath);
// Keep dashboard performance reads on a separate local SQLite handle. The collector's
// ingestion/status work can hold its primary handle during a cold scan; a read-only
// metrics request must not queue behind that work.
const performanceDb = backfill || rebuild || once ? null : openDb(dbPath);

const timers = [];
/** @type {import('node:http').Server|null} */
let server = null;

function clearTimers() {
  for (const t of timers) clearInterval(t);
  timers.length = 0;
}

function shutdown(signal) {
  log('info', `Received ${signal}, shutting down.`);
  clearTimers();
  const closeDbAndExit = () => {
    try {
      performanceDb?.close();
    } catch (err) {
      log('warn', `error closing performance db: ${(err && /** @type {any} */ (err).message) || err}`);
    }
    try {
      db.close();
    } catch (err) {
      log('warn', `error closing db: ${(err && /** @type {any} */ (err).message) || err}`);
    }
    process.exit(0);
  };
  if (server) {
    server.close(closeDbAndExit);
  } else {
    closeDbAndExit();
  }
}

async function initialRound() {
  initialRoundInProgress = true;
  try {
    for (const name of enabledProviders) {
      await collectProviderLimits(name);
    }
    for (const name of enabledProviders) {
      await collectProviderEvents(name);
    }
  } finally {
    initialRoundInProgress = false;
    refreshStatus();
  }
}

async function main() {
  if (backfill) {
    await backfillHistoricalUsage();
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(0);
    return;
  }

  if (rebuild) {
    log('info', 'Rebuilding rollups from usage_events...');
    rebuildAll(db, config);
    log('info', 'Rebuild complete.');
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(0);
    return;
  }

  if (!once) {
    // A crash between a write and its rename can strand a temp file in data/.
    for (const name of sweepStaleTempFiles(dataDir)) log('info', `removed leftover temp file ${name}`);

    // Start HTTP before the first provider round. Transcript replay and SQLite
    // cache warm-up can be slow on a cold launch; the dashboard should still open
    // immediately and show the last known snapshot while that work completes.
    log(
      'info',
      `AI usage collector starting on port ${config.port}; enabled providers: ${enabledProviders.join(', ') || '(none)'}`
    );

    try {
      server = await startServer({
        config,
        db,
        performanceDb,
        getStatus: () => lastStatus,
        hooks: {},
      });
    } catch (err) {
      if (err && /** @type {any} */ (err).code === 'EADDRINUSE') {
        log(
          'error',
          `Port ${config.port} is already in use — another collector daemon appears to still be ` +
            `running. launchd will restart this process, but if the old instance never exits this ` +
            `will keep failing; check for and stop the stale process holding the port. (${(err && /** @type {any} */ (err).message) || err})`
        );
        process.exit(1);
        return;
      }
      throw err;
    }
  }

  await initialRound();

  // One-time back-enrichment of sessions ingested before the enrichment pathway
  // existed (their lines sit behind the event cursor). Guarded by a meta key; runs
  // after initialRound so the event cursors are already at EOF and future incremental
  // rounds never re-scan the same lines.
  let reenriched = false;
  try {
    const rr = await reenrichClaudeSessions(db, ctx);
    reenriched = !!(rr && rr.ran);
  } catch (err) {
    log('warn', `advisor reenrich failed: ${(err && /** @type {any} */ (err).message) || err}`);
  }

  // On startup, classify sessions. If the one-time back-enrichment just ran, the
  // features of previously-classified sessions changed, so re-classify ALL of them;
  // otherwise just catch up on any not-yet-classified sessions.
  try {
    let ids;
    if (reenriched) {
      ids = db.prepare('SELECT session_id FROM sessions').all().map((r) => r.session_id);
    }
    const { classified } = classifyNewSessions(db, config, ids ? { sessionIds: ids } : {});
    if (classified > 0) log('info', `advisor: classified ${classified} sessions on startup`);
  } catch (err) {
    log('warn', `advisor startup classify failed: ${(err && /** @type {any} */ (err).message) || err}`);
  }

  // Generate weekly report if we don't have one for this week yet.
  try {
    const weekStart = currentWeekStart();
    const existing = getWeeklyReport(db, weekStart);
    if (!existing) {
      generateWeeklyReport(db, config, { weekStart });
      log('info', `advisor: generated weekly report for week of ${weekStart}`);
    }
  } catch (err) {
    log('warn', `advisor weekly report failed: ${(err && /** @type {any} */ (err).message) || err}`);
  }

  if (once) {
    process.stdout.write(JSON.stringify(lastStatus, null, 2) + '\n');
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(0);
    return;
  }

  if (config.providers && config.providers.claude && config.providers.claude.enabled) {
    timers.push(
      setInterval(() => {
        collectProviderLimits('claude').catch((err) =>
          log('error', `claude limits tick threw: ${(err && err.message) || err}`)
        );
      }, config.pollIntervals.claudeLimitsSec * 1000)
    );
  }

  if (config.providers && config.providers.codex && config.providers.codex.enabled) {
    timers.push(
      setInterval(() => {
        collectProviderLimits('codex').catch((err) =>
          log('error', `codex limits tick threw: ${(err && err.message) || err}`)
        );
      }, config.pollIntervals.codexLimitsSec * 1000)
    );
  }

  if (config.providers?.copilot?.enabled) {
    timers.push(setInterval(() => {
      collectProviderLimits('copilot').catch(() => log('error', 'Copilot billing refresh failed'));
    }, limitsIntervalSec('copilot') * 1000));
  }

  if (config.providers && config.providers.gemini && config.providers.gemini.enabled) {
    timers.push(
      setInterval(() => {
        collectProviderLimits('gemini').catch((err) =>
          log('error', `gemini limits tick threw: ${(err && err.message) || err}`)
        );
      }, (config.pollIntervals.geminiLimitsSec || 180) * 1000)
    );
  }

  if (config.providers && config.providers.antigravity && config.providers.antigravity.enabled) {
    timers.push(
      setInterval(() => {
        collectProviderLimits('antigravity').catch((err) =>
          log('error', `antigravity limits tick threw: ${(err && err.message) || err}`)
        );
      }, (config.pollIntervals?.antigravityLimitsSec || 60) * 1000)
    );
  }

  timers.push(
    setInterval(() => {
      for (const name of enabledProviders) {
        collectProviderEvents(name).catch((err) =>
          log('error', `${name} events tick threw: ${(err && err.message) || err}`)
        );
      }
    }, config.pollIntervals.transcriptIngestSec * 1000)
  );

  timers.push(
    setInterval(() => {
      try {
        refreshStatus();
      } catch (err) {
        log('error', `status write tick failed: ${(err && /** @type {any} */ (err).message) || err}`);
      }
    }, config.pollIntervals.statusWriteSec * 1000)
  );

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  log('error', `fatal: ${(err && err.stack) || err}`);
  process.exit(1);
});
