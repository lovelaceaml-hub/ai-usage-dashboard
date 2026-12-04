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
 * Sources, tried in order:
 *   1. local_rpc     - the running Antigravity language server's own RPCs:
 *                       RetrieveUserQuotaSummary for the quota windows (the same four
 *                       buckets the IDE's own limits panel shows) and GetUserStatus for
 *                       the plan, credits, and model names.
 *   2. agy_cli       - the installed CLI's /usage refresh and status line quota fields.
 *   3. state_vscdb   - a cached snapshot of the GetUserStatus payload, read from the IDE's own
 *                       sqlite state db when the IDE isn't running. state.vscdb also
 *                       contains refresh tokens under OTHER keys — we read only the
 *                       'antigravityUnifiedStateSync.userStatus' key, never anything else.
 */
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ProviderError } from '../lib/provider-error.js';

const execFileAsync = promisify(execFile);

const RPC_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const QUOTA_RPC_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const RPC_TIMEOUT_MS = 3000;
const AGY = path.join(os.homedir(), '.local', 'bin', 'agy');
const CLI_QUOTA_SCRIPT = fileURLToPath(new URL('./antigravity-cli-quota.py', import.meta.url));
const CLI_REFRESH_MS = 5 * 60 * 1000;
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
 * Every Antigravity language-server process in `ps -axww -o pid=,command=` output, most
 * preferred first, each with its pid + csrf token.
 *
 * A line qualifies when it runs a binary named `language_server` (Antigravity 2.12 and
 * later, at .../Antigravity.app/Contents/Resources/bin/language_server) or the older
 * `language_server_macos`, AND carries an Antigravity `--app_data_dir`. Matching only the
 * old `language_server_macos` name is what silently broke live collection when the binary
 * was renamed: discovery found nothing and every reading fell back to the cached vscdb
 * snapshot. The `--app_data_dir` guard is what keeps another vendor's identically named
 * language server (Windsurf, Codeium) out of the results.
 *
 * Order: `--app_data_dir antigravity-ide` first, then plain `--app_data_dir antigravity`.
 * Both shapes have shipped and an old build can still be running beside the current one,
 * so callers try each candidate in turn rather than trusting the first.
 *
 * Exported (pure) for tests.
 *
 * @param {string} psText
 * @returns {Array<{pid: number, csrf: string}>}
 */
export function parseAntigravityProcesses(psText) {
  if (!psText) return [];

  const ide = [];
  const legacy = [];
  for (const line of String(psText).split('\n')) {
    if (!/(?:^|[/\s])language_server(?:_macos)?(?=\s|$)/.test(line)) continue;
    const isIde = /--app_data_dir\s+antigravity-ide(?:\s|$)/.test(line);
    const isLegacy = !isIde && /--app_data_dir\s+antigravity(?:\s|$)/.test(line);
    if (!isIde && !isLegacy) continue;

    const trimmed = line.trim();
    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx === -1) continue;
    const pid = Number.parseInt(trimmed.slice(0, spaceIdx), 10);
    if (!Number.isFinite(pid)) continue;

    const csrfMatch = line.match(/--csrf_token[=\s]+(\S+)/);
    if (!csrfMatch) continue;

    (isIde ? ide : legacy).push({ pid, csrf: csrfMatch[1] });
  }

  return [...ide, ...legacy];
}

/**
 * The single most preferred Antigravity language-server process, or null when none is
 * running. Thin wrapper over parseAntigravityProcesses.
 *
 * Exported (pure) for tests.
 *
 * @param {string} psText
 * @returns {{pid: number, csrf: string}|null}
 */
export function parsePsOutput(psText) {
  const [first] = parseAntigravityProcesses(psText);
  return first || null;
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
async function postRpc(port, csrf, rpcPath) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${rpcPath}`, {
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
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

async function tryRpcCall(port, csrf) {
  const json = await postRpc(port, csrf, RPC_PATH);
  if (!json || !json.userStatus) return null;
  return json;
}

/**
 * Asks the language server for the quota summary that backs the IDE's own limits panel:
 * one group per model family, each with a weekly and a 5-hour bucket. Returns null when
 * the RPC is unavailable (older build, server not reachable) so the caller can fall back
 * to the per-model quotas in GetUserStatus, which carry the 5-hour buckets only.
 *
 * Only ever called with a port + csrf that GetUserStatus has already answered on.
 *
 * @param {number} port
 * @param {string} csrf
 * @returns {Promise<object|null>}
 */
async function tryQuotaSummaryCall(port, csrf) {
  const json = await postRpc(port, csrf, QUOTA_RPC_PATH);
  if (!json || !json.response || !Array.isArray(json.response.groups)) return null;
  return json;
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

  const candidates = parseAntigravityProcesses(psText);
  if (candidates.length === 0) return null; // no antigravity language server running

  for (const candidate of candidates) {
    let lsofText;
    try {
      const { stdout } = await execFileAsync('lsof', [
        '-nP',
        '-iTCP',
        '-sTCP:LISTEN',
        '-a',
        '-p',
        String(candidate.pid),
      ]);
      lsofText = stdout;
    } catch (err) {
      ctx?.log?.('warn', `antigravity: lsof failed: ${(err && err.message) || err}`);
      continue;
    }

    for (const port of parseLsofOutput(lsofText)) {
      const json = await tryRpcCall(port, candidate.csrf);
      if (json) {
        discoveryCache = { pid: candidate.pid, port, csrf: candidate.csrf };
        return json;
      }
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
    if (!quotaInfo || typeof quotaInfo !== 'object') continue;
    models.push({
      label: typeof c.label === 'string' ? c.label : 'unknown',
      remainingFraction:
        typeof quotaInfo.remainingFraction === 'number' ? quotaInfo.remainingFraction : undefined,
      resetTime: quotaInfo.resetTime || null,
      exhausted: quotaInfo.isExhausted === true,
    });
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

function labelForBucketKey(key) {
  if (key === 'gemini_bucket') return 'Gemini models — 5-hour limit';
  if (key === 'gemini_weekly_bucket') return 'Gemini models — weekly limit';
  if (key === 'claude_gpt_weekly_bucket') return 'Claude & GPT models — weekly limit';
  if (/^gemini_bucket_\d+$/.test(key)) return 'Gemini models — additional 5-hour limit';
  if (key === 'claude_gpt_bucket') return 'Claude & GPT models — 5-hour limit';
  if (/^claude_gpt_bucket_\d+$/.test(key)) return 'Claude & GPT models — additional 5-hour limit';
  const otherMatch = /^bucket_(\d+)$/.exec(key);
  if (otherMatch) return `Other models — limit ${otherMatch[1]}`;
  return key;
}

/**
 * Sort rank for a bucket key: gemini_bucket first, then claude_gpt_bucket, then any
 * mixed-family bucket_N keys in numeric order.
 * @param {string} key
 * @returns {number}
 */
function rankForKey(key) {
  if (key === 'gemini_bucket') return 0;
  if (key === 'gemini_weekly_bucket') return 50;
  if (key === 'claude_gpt_weekly_bucket') return 150;
  const geminiMatch = /^gemini_bucket_(\d+)$/.exec(key);
  if (geminiMatch) return Number(geminiMatch[1]);
  if (key === 'claude_gpt_bucket') return 100;
  const claudeGptMatch = /^claude_gpt_bucket_(\d+)$/.exec(key);
  if (claudeGptMatch) return 100 + Number(claudeGptMatch[1]);
  const match = /^bucket_(\d+)$/.exec(key);
  if (match) return 200 + Number(match[1]);
  return Infinity;
}

/**
 * The quota pool a model label belongs to: 'gemini', 'claude_gpt', or 'other'.
 * Exported (pure) so quota attribution can check that a model really draws on the pool
 * whose reading just moved.
 *
 * @param {string} label
 * @returns {'gemini'|'claude_gpt'|'other'}
 */
export function poolForLabel(label) {
  const family = familyForLabel(label);
  if (family === 'gemini') return 'gemini';
  if (family === 'claude' || family === 'gpt') return 'claude_gpt';
  return 'other';
}

/**
 * The model labels the IDE currently offers, grouped by quota pool. Used to list the
 * member models under each quota bar; unlike mapRpcUserStatus this keeps models that
 * carry no quotaInfo of their own, because they still draw on their pool's limit.
 *
 * Exported (pure) for tests.
 *
 * @param {object} json  parsed GetUserStatus response body
 * @returns {Record<string, string[]>}
 */
export function modelsByPoolFromUserStatus(json) {
  const configs = json?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
  const byPool = {};
  if (!Array.isArray(configs)) return byPool;

  for (const c of configs) {
    if (!c || typeof c !== 'object' || typeof c.label !== 'string') continue;
    const pool = poolForLabel(c.label);
    if (!byPool[pool]) byPool[pool] = [];
    if (!byPool[pool].includes(c.label)) byPool[pool].push(c.label);
  }
  return byPool;
}

/**
 * The model currently selected in the IDE, as a display label, or null when it can't be
 * resolved. `defaultOverrideModelConfig` names the model by an opaque placeholder id
 * (e.g. `MODEL_PLACEHOLDER_M318`); the label comes from the matching entry in
 * `clientModelConfigs`. An unresolvable id must return null rather than a guess — quota
 * attribution treats null as unattributed rather than crediting the wrong model.
 *
 * Exported (pure) for tests.
 *
 * @param {object} json  parsed GetUserStatus response body
 * @returns {string|null}
 */
export function selectedModelLabel(json) {
  const cfg = json?.userStatus?.cascadeModelConfigData;
  const selected = cfg?.defaultOverrideModelConfig?.modelOrAlias;
  const wanted = selected?.model || selected?.alias;
  if (!wanted || !Array.isArray(cfg?.clientModelConfigs)) return null;

  for (const c of cfg.clientModelConfigs) {
    const id = c?.modelOrAlias?.model || c?.modelOrAlias?.alias;
    if (id && id === wanted && typeof c.label === 'string') return c.label;
  }
  return null;
}

/**
 * The exact weekly remaining fraction per pool, keyed 'gemini' / 'claude_gpt'. The window
 * list carries only a rounded whole percent, which would lose every sub-1% movement, so
 * quota attribution reads the raw fraction from here instead.
 *
 * Exported (pure) for tests.
 *
 * @param {object} json  parsed RetrieveUserQuotaSummary response body
 * @returns {Record<string, {remaining: number, resetsAt: string|null}>}
 */
export function weeklyPoolFractions(json) {
  const groups = json?.response?.groups;
  const pools = {};
  if (!Array.isArray(groups)) return pools;

  for (const group of groups) {
    if (!group || !Array.isArray(group.buckets)) continue;
    const pool = poolForQuotaGroup(group);
    if (pool === 'other') continue;
    for (const bucket of group.buckets) {
      if (String(bucket?.window || '').toLowerCase() !== 'weekly') continue;
      const remaining =
        typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)
          ? Math.max(0, Math.min(1, bucket.remainingFraction))
          : 0;
      pools[pool] = { remaining, resetsAt: bucket.resetTime || null };
    }
  }
  return pools;
}

/** The quota pool a RetrieveUserQuotaSummary group belongs to. */
function poolForQuotaGroup(group) {
  const text = `${group?.displayName || ''} ${group?.description || ''}`;
  const bucketIds = Array.isArray(group?.buckets)
    ? group.buckets.map((b) => String(b?.bucketId || '')).join(' ')
    : '';
  if (/gemini/i.test(text) || /\bgemini\b/i.test(bucketIds)) return 'gemini';
  if (/claude|gpt/i.test(text) || /\b3p\b/i.test(bucketIds)) return 'claude_gpt';
  return 'other';
}

/**
 * Maps RetrieveUserQuotaSummary into limit windows. This is the RPC behind the IDE's own
 * limits panel. The per-model quotaInfo in GetUserStatus carries the 5-hour buckets
 * alone. The CLI also publishes weekly limits and maps them into this same shape.
 *
 * `remainingFraction` is the fraction REMAINING; utilization = (1 - remaining) * 100. Per
 * proto3 JSON semantics a bucket that omits `remainingFraction` is at exactly 0 remaining
 * (100% utilization) — that is how a fully spent 5-hour bucket arrives, so a missing value
 * must never be read as untouched headroom.
 *
 * Returns null when the payload carries no usable bucket, so the caller can fall back to
 * the per-model 5-hour buckets rather than publish an empty window list.
 *
 * Exported (pure) for tests.
 *
 * @param {object} json  parsed RetrieveUserQuotaSummary response body
 * @param {Record<string, string[]>} [modelsByPool]  member models per pool, for display
 * @returns {Array<{key: string, label: string, utilization: number, resetsAt: string|null, models: string[]}>|null}
 */
export function quotaSummaryWindows(json, modelsByPool = {}) {
  const groups = json?.response?.groups;
  if (!Array.isArray(groups) || groups.length === 0) return null;

  const windows = [];
  const usedKeys = new Set();
  let otherCounter = 0;

  for (const group of groups) {
    if (!group || !Array.isArray(group.buckets)) continue;
    const pool = poolForQuotaGroup(group);

    for (const bucket of group.buckets) {
      if (!bucket || typeof bucket !== 'object') continue;
      const window = String(bucket.window || '').toLowerCase();

      let key;
      if (pool === 'other') {
        otherCounter += 1;
        key = `bucket_${otherCounter}`;
      } else if (window === 'weekly') {
        key = `${pool}_weekly_bucket`;
      } else if (window === '5h') {
        key = `${pool}_bucket`;
      } else {
        // An unrecognised window length still describes a real limit; keep it, keyed by
        // its own bucketId so it can never collide with the two known windows.
        const slug = String(bucket.bucketId || 'window').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
        key = `${pool}_${slug}_bucket`;
      }
      if (usedKeys.has(key)) continue; // a duplicate signature is not a second limit
      usedKeys.add(key);

      const remaining =
        typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)
          ? bucket.remainingFraction
          : 0;

      windows.push({
        key,
        label: labelForBucketKey(key),
        utilization: Math.max(0, Math.min(100, Math.round((1 - remaining) * 100))),
        resetsAt: bucket.resetTime || null,
        models: [...(modelsByPool[pool] || [])],
      });
    }
  }

  if (windows.length === 0) return null;
  windows.sort((a, b) => rankForKey(a.key) - rankForKey(b.key));
  return windows;
}

/** Convert the CLI status line's documented quota fields to the provider contract. */
export function cliQuotaSnapshot(status, capturedAt) {
  const capturedMs = Date.parse(capturedAt);
  const groups = [
    { prefix: 'gemini', buckets: [] },
    { prefix: '3p', buckets: [] },
  ];
  for (const group of groups) {
    for (const window of ['5h', 'weekly']) {
      const bucketId = `${group.prefix}-${window}`;
      const reading = status?.quota?.[bucketId];
      const remainingFraction = reading?.remaining_fraction;
      const resetTime = reading?.reset_time;
      if (reading?.disabled === true || !Number.isFinite(remainingFraction) ||
          remainingFraction < 0 || remainingFraction > 1 ||
          typeof resetTime !== 'string' || !(Date.parse(resetTime) > capturedMs)) continue;
      group.buckets.push({ bucketId, window, remainingFraction, resetTime });
    }
  }
  const summary = { response: { groups } };
  const windows = quotaSummaryWindows(summary);
  if (!windows) return null;
  return {
    windows,
    meta: {
      capturedAt,
      plan: typeof status.plan_tier === 'string' ? status.plan_tier : null,
      weeklyPools: weeklyPoolFractions(summary),
    },
    source: 'agy_cli',
  };
}

let cliQuotaAttemptAt = null;
let cliQuotaCache = null;
// Each probe starts a full agy CLI session (about 30% CPU for up to 32 s), so a failing probe backs off
// (5, 10, 20, 40, then every 60 minutes) instead of retrying every 5 minutes. A success resets it.
let cliQuotaFailures = 0;
const CLI_MAX_BACKOFF_MS = 60 * 60 * 1000;

function cliQuotaWaitMs() {
  return Math.min(CLI_REFRESH_MS * 2 ** cliQuotaFailures, CLI_MAX_BACKOFF_MS);
}

async function collectCliQuota(ctx) {
  const now = Date.now();
  if (cliQuotaAttemptAt === null || now - cliQuotaAttemptAt >= cliQuotaWaitMs()) {
    cliQuotaAttemptAt = now;
    try {
      const { stdout } = await execFileAsync('/usr/bin/python3', [CLI_QUOTA_SCRIPT, AGY], {
        timeout: 32000,
        maxBuffer: 64 * 1024,
      });
      const snapshot = cliQuotaSnapshot(JSON.parse(stdout), new Date().toISOString());
      if (snapshot) {
        cliQuotaCache = snapshot;
        cliQuotaFailures = 0;
      } else {
        cliQuotaFailures += 1;
        ctx?.log?.('warn', 'antigravity: CLI returned no current quota windows');
      }
    } catch (error) {
      const reason = error?.code === 2 ? 'usage command unavailable' :
        error?.code === 3 ? 'quota panel did not return data' :
        error?.code === 4 ? 'signed-in status unavailable' :
        error?.code === 5 ? 'jq unavailable' : 'probe failed';
      cliQuotaFailures += 1;
      ctx?.log?.('warn', `antigravity: CLI quota refresh: ${reason} (next try in ${Math.round(cliQuotaWaitMs() / 60000)} min)`);
    }
  }
  if (!cliQuotaCache || now - Date.parse(cliQuotaCache.meta.capturedAt) >= 2 * CLI_REFRESH_MS) {
    return null;
  }
  return { ...cliQuotaCache, meta: { ...cliQuotaCache.meta } };
}

/**
 * Groups models sharing an identical quota (resetTime + remainingFraction) into windows.
 * `remainingFraction` is the fraction REMAINING; utilization = (1 - remaining) * 100. Per
 * proto3 JSON semantics a model that has quotaInfo but omits remainingFraction is treated
 * as 0 remaining (100% utilization) — same for `exhausted === true`. No weekly window is
 * synthesized: every returned window corresponds to a quota signature present in `models`.
 *
 * @param {Array<{label: string, remainingFraction?: number, resetTime?: string|null, exhausted?: boolean}>} models
 * @returns {Array<{key: string, label: string, utilization: number, resetsAt: string|null, models: string[]}>}
 */
export function bucketWindows(models) {
  if (!Array.isArray(models) || models.length === 0) return [];

  const groups = new Map();
  for (const m of models) {
    if (!m || typeof m !== 'object' || typeof m.label !== 'string') continue;
    const family = familyForLabel(m.label);
    const pool = family === 'gemini' ? 'gemini' : family === 'claude' || family === 'gpt' ? 'claude_gpt' : 'other';
    const exhausted = m.exhausted === true;
    const hasFraction = typeof m.remainingFraction === 'number' && Number.isFinite(m.remainingFraction);
    const effectiveRemaining = exhausted ? 0 : hasFraction ? m.remainingFraction : 0;
    const resetTime = m.resetTime || null;
    // Gemini and Claude/GPT are separate provider pools even when a fresh reset makes
    // their percentage and timestamp momentarily identical. Keep family identity in
    // the signature so that coincidence cannot collapse two real limits into one row.
    const sig = `${pool}|${resetTime || ''}|${String(effectiveRemaining)}`;
    if (!groups.has(sig)) {
      groups.set(sig, { pool, resetTime, effectiveRemaining, members: [] });
    }
    groups.get(sig).members.push(m);
  }

  const windows = [];
  let bucketCounter = 0;
  let geminiCounter = 0;
  let claudeGptCounter = 0;
  for (const group of groups.values()) {
    let key;
    if (group.pool === 'gemini') {
      geminiCounter += 1;
      key = geminiCounter === 1 ? 'gemini_bucket' : `gemini_bucket_${geminiCounter}`;
    } else if (group.pool === 'claude_gpt') {
      claudeGptCounter += 1;
      key = claudeGptCounter === 1 ? 'claude_gpt_bucket' : `claude_gpt_bucket_${claudeGptCounter}`;
    } else {
      bucketCounter += 1;
      key = `bucket_${bucketCounter}`;
    }

    const utilization = Math.max(
      0,
      Math.min(100, Math.round((1 - group.effectiveRemaining) * 100))
    );

    windows.push({
      key,
      label: labelForBucketKey(key),
      utilization,
      resetsAt: group.resetTime,
      models: [...new Set(group.members.map((m) => m.label))],
    });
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
 * Collect Antigravity quota limits from the IDE, CLI, or cached state in that order.
 *
 * @param {object} ctx  Provider context (config, log, secrets).
 * @returns {Promise<{windows: object[], meta: object, source: string}>}
 */
async function collectQuotaLimits(ctx) {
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
    // The quota summary is the same RPC the IDE's own limits panel reads, and the only
    // source of the weekly limits. It runs on the port GetUserStatus just answered on, so
    // it costs one extra local request; if it fails we still publish the 5-hour buckets
    // that GetUserStatus carries rather than dropping the reading entirely.
    const quotaJson = discoveryCache
      ? await tryQuotaSummaryCall(discoveryCache.port, discoveryCache.csrf)
      : null;
    const windows =
      quotaSummaryWindows(quotaJson, modelsByPoolFromUserStatus(rpcJson)) ||
      bucketWindows(models);
    const userTier = rpcJson.userStatus?.userTier;
    const plan = (userTier && (userTier.description || userTier.name)) || null;
    return {
      windows,
      meta: {
        plan,
        capturedAt: new Date().toISOString(),
        credits: extractCredits(rpcJson),
        // Inputs for weekly quota attribution (collector/main.js). Present only on the
        // live path: the cached vscdb snapshot has neither a weekly reading nor a
        // trustworthy notion of what was selected when it was written.
        availableModels: Object.values(modelsByPoolFromUserStatus(rpcJson)).flat(),
        selectedModel: selectedModelLabel(rpcJson),
        weeklyPools: weeklyPoolFractions(quotaJson),
      },
      source: 'local_rpc',
    };
  }

  if (!skipRpc && ctx?.config?.providers?.antigravity?.cliQuotaEnabled === true) {
    const cliQuota = await collectCliQuota(ctx);
    if (cliQuota) return cliQuota;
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


let modelCatalogCache = null;
export function parseCliModels(text) {
  return [...new Set(String(text).split('\n').map(line => line.split('\t'))
    .filter(parts => parts.length === 2 && /^(gemini|claude|gpt)-/.test(parts[0]))
    .map(parts => parts[1].trim()).filter(Boolean))];
}

export async function collectLimits(ctx) {
  const result = await collectQuotaLimits(ctx);
  if (ctx?.config?.providers?.antigravity?.catalogEnabled === true) {
    if (!modelCatalogCache || Date.now() - modelCatalogCache.at > 600000) {
      try {
        const { stdout } = await execFileAsync(AGY, ['models'], { timeout: 15000, maxBuffer: 256 * 1024 });
        const models = parseCliModels(stdout);
        if (models.length) modelCatalogCache = { at: Date.now(), models };
      } catch { /* Quota collection remains useful when catalog refresh fails. */ }
    }
    if (modelCatalogCache && Date.now() - modelCatalogCache.at <= 600000) {
      result.meta.availableModels = modelCatalogCache.models;
    }
  }
  return result;
}
