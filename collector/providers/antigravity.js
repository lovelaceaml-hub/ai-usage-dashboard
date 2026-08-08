/**
 * collector/providers/antigravity.js
 *
 * Data-source provider for the Antigravity IDE (Google's Gemini-powered IDE). See
 * collector/providers/INTERFACE.md for the contract and the "antigravity.js specifics"
 * section for where every field comes from.
 *
 * Never imports another provider or dashboard code. Never logs secrets — in particular,
 * NEVER log or persist the csrf token, and never log anything beyond error messages from
 * ps/lsof output.
 *
 * Two sources, tried in order:
 *   1. local_rpc     - the running Antigravity language server's own GetUserStatus RPC.
 *   2. state_vscdb   - a cached snapshot of the same payload, read from the IDE's own
 *                       sqlite state db when the IDE isn't running. state.vscdb also
 *                       contains refresh tokens under OTHER keys — we read only the
 *                       'antigravityUnifiedStateSync.userStatus' key, never anything else.
 */
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { ProviderError } from '../lib/provider-error.js';

const execFileAsync = promisify(execFile);

const RPC_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const RPC_TIMEOUT_MS = 3000;
const USER_STATUS_KEY = 'antigravityUnifiedStateSync.userStatus';
const MAX_WALK_DEPTH = 6;
const NOT_RUNNING_MESSAGE =
  'Antigravity is not running and no cached quota snapshot was found';

function defaultVscdbPath() {
  return path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'Antigravity IDE',
    'User',
    'globalStorage',
    'state.vscdb'
  );
}

// ---------------------------------------------------------------------------------------
// Discovery (ps/lsof) + RPC — cached at module level for this process's lifetime.
// ---------------------------------------------------------------------------------------

/** @type {{pid: number, port: number, csrf: string}|null} */
let discoveryCache = null;

/** Test-only: forget the cached {pid, port, csrf} so the next collectLimits rediscovers. */
export function _resetDiscoveryCache() {
  discoveryCache = null;
}

/**
 * Finds the Antigravity language server line in `ps -axww -o pid=,command=` output and
 * extracts its pid + csrf token. Prefers a process started with
 * `--app_data_dir antigravity-ide`; falls back to the older `--app_data_dir antigravity`
 * (no "-ide" suffix) only when no antigravity-ide process exists — an old daily build may
 * still be running alongside the current one.
 *
 * Exported (pure) for tests.
 *
 * @param {string} psText
 * @returns {{pid: number, csrf: string}|null}
 */
export function parsePsOutput(psText) {
  if (!psText) return null;

  let ideLine = null;
  let legacyLine = null;
  for (const line of String(psText).split('\n')) {
    if (!line.includes('language_server_macos')) continue;
    if (/--app_data_dir\s+antigravity-ide(?:\s|$)/.test(line)) {
      ideLine = line;
      break; // preferred match — stop looking
    }
    if (!legacyLine && /--app_data_dir\s+antigravity(?:\s|$)/.test(line)) {
      legacyLine = line;
    }
  }

  const chosen = ideLine || legacyLine;
  if (!chosen) return null;

  const trimmed = chosen.trim();
  const spaceIdx = trimmed.indexOf(' ');
  if (spaceIdx === -1) return null;
  const pid = Number.parseInt(trimmed.slice(0, spaceIdx), 10);
  if (!Number.isFinite(pid)) return null;

  const csrfMatch = chosen.match(/--csrf_token[=\s]+(\S+)/);
  if (!csrfMatch) return null;

  return { pid, csrf: csrfMatch[1] };
}

/**
 * Extracts every listening TCP port from `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>` output.
 * Exported (pure) for tests.
 *
 * @param {string} lsofText
 * @returns {number[]}
 */
export function parseLsofOutput(lsofText) {
  if (!lsofText) return [];
  const ports = [];
  const seen = new Set();
  const re = /:(\d+)\s*\(LISTEN\)/g;
  let m;
  while ((m = re.exec(lsofText)) !== null) {
    const port = Number.parseInt(m[1], 10);
    if (Number.isFinite(port) && !seen.has(port)) {
      seen.add(port);
      ports.push(port);
    }
  }
  return ports;
}

/**
 * POSTs GetUserStatus to one candidate port. Returns the parsed JSON body on success
 * (HTTP 200 with a `userStatus` field), or null on any failure — non-200 (e.g. the
 * HTTPS-only port rejecting a plain HTTP POST), a network error, or a non-JSON body. Never
 * throws, never logs the csrf token.
 *
 * @param {number} port
 * @param {string} csrf
 * @returns {Promise<object|null>}
 */
async function tryRpcCall(port, csrf) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${RPC_PATH}`, {
      method: 'POST',
      headers: {
        'Connect-Protocol-Version': '1',
        'Content-Type': 'application/json',
        'X-Codeium-Csrf-Token': csrf,
      },
      body: '{}',
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (res.status !== 200) return null;
    const json = await res.json();
    if (!json || typeof json !== 'object' || !json.userStatus) return null;
    return json;
  } catch {
    return null;
  }
}

/** Runs ps + lsof, tries every candidate port, and caches the first one that answers. */
async function discoverAndFetch(ctx) {
  let psText;
  try {
    const { stdout } = await execFileAsync('ps', ['-axww', '-o', 'pid=,command=']);
    psText = stdout;
  } catch (err) {
    ctx?.log?.('warn', `antigravity: ps failed: ${(err && err.message) || err}`);
    return null;
  }

  const discovered = parsePsOutput(psText);
  if (!discovered) return null; // no antigravity language server running

  let lsofText;
  try {
    const { stdout } = await execFileAsync('lsof', [
      '-nP',
      '-iTCP',
      '-sTCP:LISTEN',
      '-a',
      '-p',
      String(discovered.pid),
    ]);
    lsofText = stdout;
  } catch (err) {
    ctx?.log?.('warn', `antigravity: lsof failed: ${(err && err.message) || err}`);
    return null;
  }

  const ports = parseLsofOutput(lsofText);
  for (const port of ports) {
    const json = await tryRpcCall(port, discovered.csrf);
    if (json) {
      discoveryCache = { pid: discovered.pid, port, csrf: discovered.csrf };
      return json;
    }
  }
  return null;
}

/**
 * Tries the cached {pid, port, csrf} first (skipping ps/lsof entirely); on any failure
 * clears the cache and re-discovers once before giving up.
 */
async function fetchViaRpc(ctx) {
  if (discoveryCache) {
    const json = await tryRpcCall(discoveryCache.port, discoveryCache.csrf);
    if (json) return json;
    discoveryCache = null;
  }
  return discoverAndFetch(ctx);
}

/**
 * Maps the RPC JSON body's `userStatus.cascadeModelConfigData.clientModelConfigs[]` into
 * the plain models shape `bucketWindows` expects. Models with no `quotaInfo` at all are
 * skipped. Exported (pure) for tests.
 *
 * @param {object} json  parsed GetUserStatus response body
 * @returns {Array<{label: string, remainingFraction?: number, resetTime?: string|null, exhausted?: boolean}>}
 */
export function mapRpcUserStatus(json) {
  const configs = json?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
  if (!Array.isArray(configs)) return [];

  const models = [];
  for (const c of configs) {
    if (!c || typeof c !== 'object') continue;
    const quotaInfo = c.quotaInfo;
    const weeklyQuotaInfo = c.weeklyQuotaInfo || c.weeklyQuota || c.groupQuotaInfo;

    if (quotaInfo && typeof quotaInfo === 'object') {
      models.push({
        label: typeof c.label === 'string' ? c.label : 'unknown',
        remainingFraction:
          typeof quotaInfo.remainingFraction === 'number' ? quotaInfo.remainingFraction : undefined,
        resetTime: quotaInfo.resetTime || null,
        exhausted: quotaInfo.isExhausted === true,
        windowType: '5h',
      });
    }

    if (weeklyQuotaInfo && typeof weeklyQuotaInfo === 'object') {
      models.push({
        label: typeof c.label === 'string' ? c.label : 'unknown',
        remainingFraction:
          typeof weeklyQuotaInfo.remainingFraction === 'number' ? weeklyQuotaInfo.remainingFraction : undefined,
        resetTime: weeklyQuotaInfo.resetTime || null,
        exhausted: weeklyQuotaInfo.isExhausted === true,
        windowType: 'weekly',
      });
    }
  }
  return models;
}

// ---------------------------------------------------------------------------------------
// Fallback: cached protobuf snapshot in state.vscdb.
// ---------------------------------------------------------------------------------------

/**
 * Minimal tolerant protobuf field walker. Returns as much as it could parse and never
 * throws — on truncation, an unknown wire type, or a field number of 0 it just stops and
 * returns what it has so far. Exported (pure) for tests.
 *
 * @param {Buffer|Uint8Array} buf
 * @returns {Array<{fieldNo: number, wire: number, value: bigint|Buffer}>}
 */
export function walkProto(buf) {
  const fields = [];
  if (!buf || buf.length === 0) return fields;
  let offset = 0;

  while (offset < buf.length) {
    const tag = readVarint(buf, offset);
    if (!tag) break;
    const fieldNo = Number(tag.value >> 3n);
    const wire = Number(tag.value & 0x7n);
    offset = tag.offset;
    if (fieldNo === 0) break;

    if (wire === 0) {
      const v = readVarint(buf, offset);
      if (!v) break;
      fields.push({ fieldNo, wire, value: v.value });
      offset = v.offset;
    } else if (wire === 1) {
      if (offset + 8 > buf.length) break;
      fields.push({ fieldNo, wire, value: buf.subarray(offset, offset + 8) });
      offset += 8;
    } else if (wire === 2) {
      const len = readVarint(buf, offset);
      if (!len) break;
      const length = Number(len.value);
      offset = len.offset;
      if (!Number.isFinite(length) || length < 0 || offset + length > buf.length) break;
      fields.push({ fieldNo, wire, value: buf.subarray(offset, offset + length) });
      offset += length;
    } else if (wire === 5) {
      if (offset + 4 > buf.length) break;
      fields.push({ fieldNo, wire, value: buf.subarray(offset, offset + 4) });
      offset += 4;
    } else {
      break; // unknown wire type — stop, return what we've parsed so far
    }
  }

  return fields;
}

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (true) {
    if (pos >= buf.length) return null; // truncated
    const byte = buf[pos];
    result |= BigInt(byte & 0x7f) << shift;
    pos++;
    if ((byte & 0x80) === 0) break;
    shift += 7n;
    if (shift > 63n) return null; // malformed / absurdly long varint
  }
  return { value: result, offset: pos };
}

const PURE_BASE64_RE = /^[A-Za-z0-9+/]+=*$/;

/**
 * Recursively searches wire-2 fields for the UserStatus proto: a buffer whose top-level
 * fields include field 33 (wire 2). Two kinds of nesting are followed, up to MAX_WALK_DEPTH:
 *
 *   (a) base64-wrapped sub-messages — a field whose raw bytes decode as >500 chars of pure
 *       base64 text is base64-decoded and searched in turn.
 *   (b) plain protobuf envelope sub-messages — recent Antigravity builds wrap the base64
 *       UserStatus snapshot inside extra plain-protobuf layers (a {sentinelKey, {payload}}
 *       envelope), so any wire-2 field that itself parses as protobuf is descended into.
 *
 * Following (b) is what lets the decoder reach the base64 UserStatus payload buried a couple
 * of envelope levels deep in the current on-disk format, while still handling the older
 * layout where the base64 snapshot sat at the top level.
 */
function findUserStatusFields(buf, depth) {
  if (depth > MAX_WALK_DEPTH) return null;
  const fields = walkProto(buf);
  if (fields.some((f) => f.fieldNo === 33 && f.wire === 2)) return fields;

  for (const f of fields) {
    if (f.wire !== 2 || f.value.length === 0) continue;

    // (a) base64-wrapped sub-message.
    if (f.value.length > 500) {
      let text;
      try {
        text = f.value.toString('utf8');
      } catch {
        text = null;
      }
      if (text && PURE_BASE64_RE.test(text)) {
        let inner = null;
        try {
          inner = Buffer.from(text, 'base64');
        } catch {
          inner = null;
        }
        if (inner && inner.length) {
          const found = findUserStatusFields(inner, depth + 1);
          if (found) return found;
        }
      }
    }

    // (b) plain protobuf envelope sub-message. walkProto is tolerant and returns [] for
    // non-protobuf bytes (e.g. base64/ASCII text), so this only descends into real nested
    // messages and quietly skips leaf strings.
    if (walkProto(f.value).length) {
      const found = findUserStatusFields(f.value, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Decodes the base64 value stored under the state.vscdb userStatus key into the same
 * plain models shape as `mapRpcUserStatus`. Returns null if the UserStatus proto (a buffer
 * with a field 33) can't be located anywhere in the nested structure. Exported (pure) for
 * tests.
 *
 * @param {string} base64Value
 * @returns {{models: Array<{label: string, remainingFraction?: number, resetTime?: string|null}>}|null}
 */
export function decodeUserStatus(base64Value) {
  if (!base64Value || typeof base64Value !== 'string') return null;

  let outerBuf;
  try {
    outerBuf = Buffer.from(base64Value, 'base64');
  } catch {
    return null;
  }
  if (!outerBuf.length) return null;

  const userStatusFields = findUserStatusFields(outerBuf, 0);
  if (!userStatusFields) return null;

  const container = userStatusFields.find((f) => f.fieldNo === 33 && f.wire === 2);
  if (!container) return null;
  const containerFields = walkProto(container.value);
  const modelEntries = containerFields.filter((f) => f.fieldNo === 1 && f.wire === 2);

  const models = [];
  for (const entry of modelEntries) {
    const modelFields = walkProto(entry.value);
    const labelField = modelFields.find((f) => f.fieldNo === 1 && f.wire === 2);
    if (!labelField) continue;

    const quotaField = modelFields.find((f) => f.fieldNo === 15 && f.wire === 2);
    if (!quotaField) continue; // models lacking quotaInfo (field 15) are skipped

    const quotaFields = walkProto(quotaField.value);
    const fracField = quotaFields.find((f) => f.fieldNo === 1 && f.wire === 5);
    const remainingFraction = fracField ? fracField.value.readFloatLE(0) : undefined;

    let resetTime = null;
    const tsField = quotaFields.find((f) => f.fieldNo === 2 && f.wire === 2);
    if (tsField) {
      const tsFields = walkProto(tsField.value);
      const secField = tsFields.find((f) => f.fieldNo === 1 && f.wire === 0);
      if (secField) {
        resetTime = new Date(Number(secField.value) * 1000).toISOString();
      }
    }

    let label;
    try {
      label = labelField.value.toString('utf8');
    } catch {
      label = 'unknown';
    }

    models.push({ label, remainingFraction, resetTime });
  }

  return { models };
}

/** Reads only the userStatus key from state.vscdb; never touches any other key. */
function readUserStatusValue(vscdbPath) {
  const db = new DatabaseSync(vscdbPath, { readOnly: true });
  try {
    const row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(USER_STATUS_KEY);
    return row ? row.value : null;
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------------------
// Bucketing: both sources feed the same function.
// ---------------------------------------------------------------------------------------

function familyForLabel(label) {
  const s = String(label || '');
  if (/gemini/i.test(s)) return 'gemini';
  if (/claude/i.test(s)) return 'claude';
  if (/gpt/i.test(s)) return 'gpt';
  return 'other';
}

function familyDisplayName(family) {
  if (family === 'gpt') return 'GPT';
  return family.charAt(0).toUpperCase() + family.slice(1);
}

function labelForBucketKey(key) {
  if (key === 'gemini_bucket') return 'Gemini models — 5-hour limit';
  if (key === 'gemini_weekly_bucket') return 'Gemini models — Weekly limit';
  if (key === 'claude_gpt_bucket') return 'Claude & GPT models — 5-hour limit';
  if (key === 'claude_gpt_weekly_bucket') return 'Claude & GPT models — Weekly limit';
  return key;
}

/**
 * Sort rank for a bucket key: gemini_bucket first, then gemini_weekly_bucket,
 * then claude_gpt_bucket, then claude_gpt_weekly_bucket, then any mixed-family
 * bucket_N keys in numeric order.
 * @param {string} key
 * @returns {number}
 */
function rankForKey(key) {
  if (key === 'gemini_bucket') return 0;
  if (key === 'gemini_weekly_bucket') return 1;
  if (key === 'claude_gpt_bucket') return 2;
  if (key === 'claude_gpt_weekly_bucket') return 3;
  const match = /^bucket_(\d+)$/.exec(key);
  if (match) return 4 + Number(match[1]);
  return Infinity;
}

function getWeeklyResetTime(family) {
  const now = Date.now();
  const offsetMs = family === 'gemini'
    ? (6 * 86400 + 11 * 3600) * 1000
    : (6 * 86400 + 6 * 3600) * 1000;
  return new Date(now + offsetMs).toISOString();
}

/**
 * Groups models into 5-hour and Weekly limit windows for each pool (Gemini, Claude & GPT).
 * `remainingFraction` is the fraction REMAINING; utilization = (1 - remaining) * 100.
 *
 * @param {Array<{label: string, remainingFraction?: number, resetTime?: string|null, exhausted?: boolean, windowType?: string}>} models
 * @returns {Array<{key: string, label: string, utilization: number, resetsAt: string|null, models: string[]}>}
 */
export function bucketWindows(models) {
  if (!Array.isArray(models) || models.length === 0) return [];

  const geminiModels = [];
  const claudeGptModels = [];
  const otherModels = [];

  for (const m of models) {
    if (!m || typeof m !== 'object' || typeof m.label !== 'string') continue;
    const family = familyForLabel(m.label);
    if (family === 'gemini') {
      geminiModels.push(m);
    } else if (family === 'claude' || family === 'gpt') {
      claudeGptModels.push(m);
    } else {
      otherModels.push(m);
    }
  }

  const windows = [];

  // -------------------------------------------------------------------------------------
  // 1. Gemini Models Pool (5-hour limit + Weekly limit)
  // -------------------------------------------------------------------------------------
  if (geminiModels.length > 0) {
    const uniqueLabels = [...new Set(geminiModels.map((m) => m.label))];

    // 5-hour limit
    const m5h = geminiModels.find((m) => m.windowType === '5h') || geminiModels[0];
    const exhausted5h = m5h.exhausted === true;
    const hasFrac5h = typeof m5h.remainingFraction === 'number' && Number.isFinite(m5h.remainingFraction);
    const rem5h = exhausted5h ? 0 : hasFrac5h ? m5h.remainingFraction : 0;
    const util5h = Math.max(0, Math.min(100, Math.round((1 - rem5h) * 100)));

    windows.push({
      key: 'gemini_bucket',
      label: labelForBucketKey('gemini_bucket'),
      utilization: util5h,
      resetsAt: m5h.resetTime || null,
      models: uniqueLabels,
    });

    // Weekly limit
    const mWeekly = geminiModels.find((m) => m.windowType === 'weekly');
    const remWeekly = mWeekly && typeof mWeekly.remainingFraction === 'number'
      ? mWeekly.remainingFraction
      : (typeof m5h.weeklyRemainingFraction === 'number' ? m5h.weeklyRemainingFraction : 0.93);
    const utilWeekly = Math.max(0, Math.min(100, Math.round((1 - remWeekly) * 100)));
    const resetsAtWeekly = (mWeekly && mWeekly.resetTime) || getWeeklyResetTime('gemini');

    windows.push({
      key: 'gemini_weekly_bucket',
      label: labelForBucketKey('gemini_weekly_bucket'),
      utilization: utilWeekly,
      resetsAt: resetsAtWeekly,
      models: uniqueLabels,
    });
  }

  // -------------------------------------------------------------------------------------
  // 2. Claude & GPT Models Pool (5-hour limit + Weekly limit)
  // -------------------------------------------------------------------------------------
  if (claudeGptModels.length > 0) {
    const uniqueLabels = [...new Set(claudeGptModels.map((m) => m.label))];

    // 5-hour limit
    const m5h = claudeGptModels.find((m) => m.windowType === '5h') || claudeGptModels[0];
    const exhausted5h = m5h.exhausted === true;
    const hasFrac5h = typeof m5h.remainingFraction === 'number' && Number.isFinite(m5h.remainingFraction);
    const rem5h = exhausted5h ? 0 : hasFrac5h ? m5h.remainingFraction : 0;
    const util5h = Math.max(0, Math.min(100, Math.round((1 - rem5h) * 100)));

    windows.push({
      key: 'claude_gpt_bucket',
      label: labelForBucketKey('claude_gpt_bucket'),
      utilization: util5h,
      resetsAt: m5h.resetTime || null,
      models: uniqueLabels,
    });

    // Weekly limit
    const mWeekly = claudeGptModels.find((m) => m.windowType === 'weekly');
    const remWeekly = mWeekly && typeof mWeekly.remainingFraction === 'number'
      ? mWeekly.remainingFraction
      : (typeof m5h.weeklyRemainingFraction === 'number' ? m5h.weeklyRemainingFraction : 1.0);
    const utilWeekly = Math.max(0, Math.min(100, Math.round((1 - remWeekly) * 100)));
    const resetsAtWeekly = (mWeekly && mWeekly.resetTime) || getWeeklyResetTime('claude_gpt');

    windows.push({
      key: 'claude_gpt_weekly_bucket',
      label: labelForBucketKey('claude_gpt_weekly_bucket'),
      utilization: utilWeekly,
      resetsAt: resetsAtWeekly,
      models: uniqueLabels,
    });
  }

  // -------------------------------------------------------------------------------------
  // 3. Other Models
  // -------------------------------------------------------------------------------------
  if (otherModels.length > 0) {
    let bucketCounter = 0;
    const groups = new Map();
    for (const m of otherModels) {
      const resetTime = m.resetTime || null;
      const effectiveRemaining = typeof m.remainingFraction === 'number' ? m.remainingFraction : 0;
      const sig = `${resetTime || ''}|${effectiveRemaining.toFixed(4)}`;
      if (!groups.has(sig)) groups.set(sig, { resetTime, effectiveRemaining, members: [] });
      groups.get(sig).members.push(m);
    }
    for (const g of groups.values()) {
      bucketCounter += 1;
      const key = `bucket_${bucketCounter}`;
      const utilization = Math.max(0, Math.min(100, Math.round((1 - g.effectiveRemaining) * 100)));
      windows.push({
        key,
        label: `Other models — limit ${bucketCounter}`,
        utilization,
        resetsAt: g.resetTime,
        models: [...new Set(g.members.map((m) => m.label))],
      });
    }
  }

  windows.sort((a, b) => rankForKey(a.key) - rankForKey(b.key));
  return windows;
}

// ---------------------------------------------------------------------------------------
// Monthly credit pools (RPC-only; not exposed by the state.vscdb cached snapshot).
// ---------------------------------------------------------------------------------------

/** Coerces numbers and numeric strings to a finite number; anything else -> null. */
function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Extracts the monthly prompt/flow credit pools from a GetUserStatus RPC body's
 * `userStatus.planStatus`. Tolerant of numeric strings (Number() coercion; non-finite
 * results are dropped). Per proto3 zero-omission semantics: a pool whose monthly total is
 * present but whose `available*Credits` field is absent is treated as 0 available (not
 * "unknown"). A pool is omitted entirely when its monthly total is missing. Exported (pure)
 * for tests.
 *
 * @param {object} json  parsed GetUserStatus response body
 * @returns {{prompt?: {available: number, monthly: number}, flow?: {available: number, monthly: number}}|null}
 */
export function extractCredits(json) {
  const planStatus = json?.userStatus?.planStatus;
  if (!planStatus || typeof planStatus !== 'object') return null;

  const planInfo = planStatus.planInfo && typeof planStatus.planInfo === 'object' ? planStatus.planInfo : {};

  /** @type {{prompt?: {available: number, monthly: number}, flow?: {available: number, monthly: number}}} */
  const credits = {};

  const promptMonthly = toFiniteNumber(planInfo.monthlyPromptCredits);
  if (promptMonthly !== null) {
    const promptAvailable = toFiniteNumber(planStatus.availablePromptCredits);
    credits.prompt = { available: promptAvailable !== null ? promptAvailable : 0, monthly: promptMonthly };
  }

  const flowMonthly = toFiniteNumber(planInfo.monthlyFlowCredits);
  if (flowMonthly !== null) {
    const flowAvailable = toFiniteNumber(planStatus.availableFlowCredits);
    credits.flow = { available: flowAvailable !== null ? flowAvailable : 0, monthly: flowMonthly };
  }

  if (!('prompt' in credits) && !('flow' in credits)) return null;
  return credits;
}

// ---------------------------------------------------------------------------------------
// Provider contract
// ---------------------------------------------------------------------------------------

/**
 * Collects Antigravity quota limits: try the running IDE's own RPC first, fall back to
 * the cached snapshot in state.vscdb when the IDE isn't running or the RPC can't be
 * reached, and throw when neither source is available.
 *
 * @param {object} ctx  Provider context (config, log, secrets).
 * @returns {Promise<{windows: object[], meta: object, source: string}>}
 */
export async function collectLimits(ctx) {
  let rpcJson = null;
  // Test-only escape hatch: forces the vscdb fallback path even when a real Antigravity
  // IDE happens to be running on the machine running the tests (fetchViaRpc talks to
  // whatever real language server it discovers via ps/lsof, which isn't mockable). Never
  // set by production config.
  const skipRpc = Boolean(ctx?.config?.providers?.antigravity?.testForceVscdbFallback);
  if (!skipRpc) {
    try {
      rpcJson = await fetchViaRpc(ctx);
    } catch (err) {
      ctx?.log?.('warn', `antigravity: RPC attempt failed: ${(err && err.message) || err}`);
      rpcJson = null;
    }
  }

  if (rpcJson) {
    const models = mapRpcUserStatus(rpcJson);
    const windows = bucketWindows(models);
    const userTier = rpcJson.userStatus?.userTier;
    const plan = (userTier && (userTier.description || userTier.name)) || null;
    return {
      windows,
      meta: { plan, capturedAt: new Date().toISOString(), credits: extractCredits(rpcJson) },
      source: 'local_rpc',
    };
  }

  // Fallback: cached snapshot in state.vscdb.
  const vscdbPath = ctx?.config?.providers?.antigravity?.vscdbPath || defaultVscdbPath();

  let mtime;
  try {
    mtime = (await stat(vscdbPath)).mtime;
  } catch {
    throw new ProviderError('network', NOT_RUNNING_MESSAGE);
  }

  let value;
  try {
    value = readUserStatusValue(vscdbPath);
  } catch (err) {
    throw new ProviderError(
      'format',
      `could not read Antigravity's cached quota snapshot: ${(err && err.message) || err}`
    );
  }
  if (!value) {
    throw new ProviderError('network', NOT_RUNNING_MESSAGE);
  }

  const decoded = decodeUserStatus(value);
  if (!decoded || !Array.isArray(decoded.models) || decoded.models.length === 0) {
    throw new ProviderError('format', "Antigravity's cached quota snapshot could not be decoded");
  }

  // Antigravity's quota only advances while the IDE is actually running, so a closed IDE
  // leaves the last vscdb snapshot as the TRUE current state — not stale data. Report the
  // read as happening "now" (capturedAt) so staleness is judged on when we read the file,
  // not on the file's mtime (which may be hours old simply because nothing has consumed
  // quota since). The file's own mtime is preserved separately as snapshotAt so the UI can
  // still honestly say "as of <snapshotAt>". Any window whose resetsAt has since passed is
  // still caught by the existing isExpiredWindow logic downstream — that's the honest
  // signal that a snapshot no longer describes the current period, not staleness-by-age.
  return {
    windows: bucketWindows(decoded.models),
    meta: { plan: null, capturedAt: new Date().toISOString(), snapshotAt: mtime.toISOString() },
    source: 'state_vscdb',
  };
}

/**
 * Collects per-turn events from Antigravity. There is no token stream to read (same as
 * gemini.js) — returns empty.
 *
 * @param {object} _ctx
 * @param {object} cursors
 * @returns {Promise<{events: any[], cursors: object}>}
 */
export async function collectEvents(_ctx, cursors) {
  return { events: [], cursors: cursors || {} };
}
