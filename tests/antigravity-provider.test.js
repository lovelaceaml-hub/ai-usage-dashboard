// @ts-check
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, mkdtempSync, utimesSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  collectEvents,
  collectLimits,
  parsePsOutput,
  parseAntigravityProcesses,
  quotaSummaryWindows,
  cliQuotaSnapshot,
  modelsByPoolFromUserStatus,
  selectedModelLabel,
  weeklyPoolFractions,
  poolForLabel,
  parseLsofOutput,
  walkProto,
  decodeUserStatus,
  mapRpcUserStatus,
  bucketWindows,
  extractCredits,
  _resetDiscoveryCache,
} from '../collector/providers/antigravity.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ============================================================================
// Fixture loading
// ============================================================================

function loadFixture(filename) {
  const path = join(__dirname, 'fixtures', filename);
  const content = readFileSync(path, 'utf8');
  return JSON.parse(content);
}

const ANTIGRAVITY_FIXTURE = loadFixture('antigravity-userstatus.json');
const QUOTA_SUMMARY_FIXTURE = loadFixture('antigravity-quota-summary.json');

test('Antigravity CLI reports four account windows and preserves weekly precision', () => {
  const capturedAt = '2026-11-24T06:08:00Z';
  const resetTime = '2026-11-24T11:00:00Z';
  const reading = (remaining) => ({
    remaining_fraction: remaining,
    reset_time: resetTime,
  });
  const result = cliQuotaSnapshot({
    plan_tier: 'Google AI Pro',
    quota: {
      'gemini-5h': reading(0.9631),
      'gemini-weekly': reading(0.7264),
      '3p-5h': reading(0),
      '3p-weekly': reading(1),
    },
  }, capturedAt);
  assert.equal(result.source, 'agy_cli');
  assert.equal(result.meta.capturedAt, capturedAt);
  assert.equal(result.meta.plan, 'Google AI Pro');
  assert.equal(result.meta.weeklyPools.gemini.remaining, 0.7264);
  assert.deepEqual(result.windows.map(({ key, utilization }) => [key, utilization]), [
    ['gemini_bucket', 4],
    ['gemini_weekly_bucket', 27],
    ['claude_gpt_bucket', 100],
    ['claude_gpt_weekly_bucket', 0],
  ]);
});

test('Antigravity CLI skips expired, disabled, missing and unrecognized limits', () => {
  const capturedAt = '2026-11-24T06:08:00Z';
  const future = '2026-11-24T11:00:00Z';
  const result = cliQuotaSnapshot({ quota: {
    'gemini-5h': { remaining_fraction: 1, reset_time: capturedAt },
    'gemini-weekly': { remaining_fraction: 0.25, reset_time: future, disabled: true },
    '3p-5h': { remaining_amount: 50, reset_time: future },
    '3p-weekly': { remaining_fraction: 1.1, reset_time: future },
    'other-5h': { remaining_fraction: 1, reset_time: future },
  } }, capturedAt);
  assert.equal(result, null);
  assert.equal(cliQuotaSnapshot({ quota: null }, capturedAt), null);
});

// A real `ps -axww -o pid=,command=` line from Antigravity 2.12, trimmed to the flags
// discovery reads. The binary is `.../Resources/bin/language_server` — the rename from
// `language_server_macos` is what broke live collection on 2026-09-03.
const MODERN_PS_LINE =
  '16078 /Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone ' +
  '--override_ide_name antigravity --csrf_token modern-csrf-1 --app_data_dir antigravity ' +
  '--api_server_url https://generativelanguage.googleapis.com';

// ============================================================================
// Protobuf helpers for synthetic encoding
// ============================================================================

/**
 * Encode a varint to bytes (little-endian base-128).
 */
function encodeVarint(n) {
  const bytes = [];
  let num = BigInt(n);
  while (num >= 128n) {
    bytes.push(Number((num & 0x7fn) | 0x80n));
    num = num >> 7n;
  }
  bytes.push(Number(num));
  return Buffer.from(bytes);
}

/**
 * Encode a protobuf tag: (fieldNo << 3) | wireType.
 */
function tag(fieldNo, wireType) {
  return encodeVarint((fieldNo << 3) | wireType);
}

/**
 * Encode a length-delimited field (wire type 2).
 */
function lenDelim(fieldNo, bytes) {
  return Buffer.concat([tag(fieldNo, 2), encodeVarint(bytes.length), bytes]);
}

/**
 * Encode a fixed32 float field (wire type 5).
 */
function float32Field(fieldNo, value) {
  const buf = Buffer.allocUnsafe(4);
  buf.writeFloatLE(value, 0);
  return Buffer.concat([tag(fieldNo, 5), buf]);
}

/**
 * Encode a varint field (wire type 0).
 */
function varintField(fieldNo, value) {
  return Buffer.concat([tag(fieldNo, 0), encodeVarint(value)]);
}

/**
 * Builds a synthetic protobuf UserStatus message with a field 33 containing models.
 * Returns the raw bytes (not base64).
 */
function buildSyntheticUserStatusProto(models) {
  // models is an array of { label: string, remainingFraction: number, resetEpochSeconds: number }

  const containerFields = [];
  for (const m of models) {
    // Each model is: field 1 (label string) + field 15 (quota message)
    const labelBytes = lenDelim(1, Buffer.from(m.label, 'utf8'));

    // quota message: field 1 (float32) + field 2 (Timestamp with field 1 = epoch seconds)
    const quotaFields = [];
    if (typeof m.remainingFraction === 'number') {
      quotaFields.push(float32Field(1, m.remainingFraction));
    }
    if (typeof m.resetEpochSeconds === 'number') {
      // Timestamp message: field 1 (varint seconds)
      const tsMsg = varintField(1, m.resetEpochSeconds);
      quotaFields.push(lenDelim(2, tsMsg));
    }
    const quotaBytes = Buffer.concat(quotaFields);
    const quotaField = lenDelim(15, quotaBytes);

    const modelMsg = Buffer.concat([labelBytes, quotaField]);
    containerFields.push(lenDelim(1, modelMsg));
  }

  const containerBytes = Buffer.concat(containerFields);
  const field33 = lenDelim(33, containerBytes);

  return field33;
}

// ============================================================================
// Tests: collectEvents
// ============================================================================

test('antigravity: collectEvents returns empty events', async () => {
  const result = await collectEvents({}, {});
  assert.deepStrictEqual(result, { events: [], cursors: {} });
});

test('antigravity: collectEvents echoes back passed cursors', async () => {
  const cursors = { some: 'cursor' };
  const result = await collectEvents({}, cursors);
  assert.deepStrictEqual(result.cursors, cursors);
});

// ============================================================================
// Tests: parsePsOutput
// ============================================================================

test('antigravity: parsePsOutput prefers --app_data_dir antigravity-ide over antigravity', (t) => {
  const psOutput = `
    1234 /path/to/language_server_macos --app_data_dir antigravity --csrf_token old-csrf-abc123
    5678 /path/to/language_server_macos --app_data_dir antigravity-ide --csrf_token new-csrf-def456
  `;
  const result = parsePsOutput(psOutput);
  assert.deepStrictEqual(result, { pid: 5678, csrf: 'new-csrf-def456' });
});

test('antigravity: parsePsOutput falls back to --app_data_dir antigravity when no -ide line', (t) => {
  const psOutput = `
    1234 /path/to/language_server_macos --app_data_dir antigravity --csrf_token old-csrf-token
  `;
  const result = parsePsOutput(psOutput);
  assert.deepStrictEqual(result, { pid: 1234, csrf: 'old-csrf-token' });
});

test('antigravity: parsePsOutput returns null when no matching process', (t) => {
  const psOutput = `
    1234 /path/to/other_binary
    5678 /path/to/another_app
  `;
  const result = parsePsOutput(psOutput);
  assert.strictEqual(result, null);
});

test('antigravity: parsePsOutput returns null on empty input', (t) => {
  const result = parsePsOutput('');
  assert.strictEqual(result, null);
});

test('antigravity: parsePsOutput returns null if line lacks csrf_token', (t) => {
  const psOutput = '1234 /path/to/language_server_macos --app_data_dir antigravity-ide';
  const result = parsePsOutput(psOutput);
  assert.strictEqual(result, null);
});

// ============================================================================
// Tests: parseLsofOutput
// ============================================================================

test('antigravity: parseLsofOutput extracts listening TCP ports', (t) => {
  const lsofOutput = `
    COMMAND     PID   USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
    language_  77790 anthony   12u  IPv4 ...     0x123  0t0  12345 TCP 127.0.0.1:63849 (LISTEN)
    language_  77790 anthony   13u  IPv4 ...     0x456  0t0  54321 TCP 127.0.0.1:63850 (LISTEN)
  `;
  const result = parseLsofOutput(lsofOutput);
  assert.deepStrictEqual(result, [63849, 63850]);
});

test('antigravity: parseLsofOutput dedupes ports', (t) => {
  const lsofOutput = `
    TCP 127.0.0.1:8080 (LISTEN)
    TCP 127.0.0.1:9090 (LISTEN)
    TCP 127.0.0.1:8080 (LISTEN)
  `;
  const result = parseLsofOutput(lsofOutput);
  assert.deepStrictEqual(result, [8080, 9090]);
});

test('antigravity: parseLsofOutput returns empty array on no matches', (t) => {
  const lsofOutput = 'TCP 127.0.0.1:8080 (ESTABLISHED)\nTCP 127.0.0.1:9090 (TIME_WAIT)';
  const result = parseLsofOutput(lsofOutput);
  assert.deepStrictEqual(result, []);
});

test('antigravity: parseLsofOutput handles empty input', (t) => {
  const result = parseLsofOutput('');
  assert.deepStrictEqual(result, []);
});

// ============================================================================
// Tests: mapRpcUserStatus
// ============================================================================

test('antigravity: mapRpcUserStatus on real fixture returns 8 models', (t) => {
  const models = mapRpcUserStatus(ANTIGRAVITY_FIXTURE);
  assert.strictEqual(models.length, 8, '8 models from fixture');
  assert.ok(models.every((m) => !('windowType' in m)), 'mapped payload contains only source quota rows');

  // Check one of each type
  const gemini = models.find((m) => m.label.includes('Gemini 3.5 Flash (High)'));
  assert.ok(gemini, 'has Gemini model');
  assert.strictEqual(gemini.remainingFraction, 0.807578, 'Gemini has correct remaining fraction');
  assert.strictEqual(gemini.resetTime, '2026-07-17T00:29:41Z', 'Gemini has correct reset time');

  const claude = models.find((m) => m.label.includes('Claude Sonnet'));
  assert.ok(claude, 'has Claude model');
  assert.strictEqual(claude.remainingFraction, 0.205364, 'Claude has correct remaining fraction');

  const gpt = models.find((m) => m.label.includes('GPT-OSS'));
  assert.ok(gpt, 'has GPT model');
  assert.strictEqual(gpt.remainingFraction, 0.205364, 'GPT has correct remaining fraction');
});

test('antigravity: mapRpcUserStatus skips models without quotaInfo', (t) => {
  const json = {
    userStatus: {
      cascadeModelConfigData: {
        clientModelConfigs: [
          { label: 'Model A', quotaInfo: { remainingFraction: 0.5, resetTime: '2026-07-17T00:00:00Z' } },
          { label: 'Model B' }, // no quotaInfo
          { label: 'Model C', quotaInfo: null }, // quotaInfo is null
        ],
      },
    },
  };
  const models = mapRpcUserStatus(json);
  assert.strictEqual(models.length, 1, 'only 1 model (Model A has quotaInfo)');
  assert.strictEqual(models[0].label, 'Model A');
});

test('antigravity: mapRpcUserStatus handles missing cascadeModelConfigData', (t) => {
  const json = { userStatus: {} };
  const models = mapRpcUserStatus(json);
  assert.deepStrictEqual(models, []);
});

test('antigravity: mapRpcUserStatus ignores unsupported weekly-looking fields', (t) => {
  const json = {
    userStatus: {
      cascadeModelConfigData: {
        clientModelConfigs: [
          {
            label: 'Gemini 3.5 Flash',
            quotaInfo: { remainingFraction: 0.81, resetTime: '2026-07-17T00:00:00Z' },
            weeklyQuotaInfo: { remainingFraction: 0.93, resetTime: '2026-07-24T00:00:00Z' },
            weeklyQuota: { remainingFraction: 0.92, resetTime: '2026-07-25T00:00:00Z' },
            groupQuotaInfo: { remainingFraction: 0.91, resetTime: '2026-07-26T00:00:00Z' },
          },
        ],
      },
    },
  };

  const models = mapRpcUserStatus(json);
  assert.strictEqual(models.length, 1, 'only the actual quotaInfo row is mapped');
  assert.deepStrictEqual(models[0], {
    label: 'Gemini 3.5 Flash',
    remainingFraction: 0.81,
    resetTime: '2026-07-17T00:00:00Z',
    exhausted: false,
  });
});

// ============================================================================
// Tests: bucketWindows
// ============================================================================

test('antigravity: bucketWindows on fixture creates only the two source-backed 5-hour pools', (t) => {
  const models = mapRpcUserStatus(ANTIGRAVITY_FIXTURE);
  const windows = bucketWindows(models);

  assert.strictEqual(windows.length, 2, '2 windows from fixture (one 5-hour pool per family)');
  assert.deepStrictEqual(
    windows.map((w) => w.key),
    ['gemini_bucket', 'claude_gpt_bucket'],
    'no weekly windows are synthesized'
  );

  const geminiBucket = windows.find((w) => w.key === 'gemini_bucket');
  assert.ok(geminiBucket, 'has gemini_bucket');
  assert.strictEqual(geminiBucket.label, 'Gemini models — 5-hour limit');
  assert.strictEqual(geminiBucket.utilization, 19, 'Gemini 5-hour utilization ~19%');
  assert.strictEqual(geminiBucket.resetsAt, '2026-07-17T00:29:41Z');
  assert.strictEqual(geminiBucket.models.length, 5, '5 Gemini models in bucket');

  const claudeGptBucket = windows.find((w) => w.key === 'claude_gpt_bucket');
  assert.ok(claudeGptBucket, 'has claude_gpt_bucket');
  assert.strictEqual(claudeGptBucket.label, 'Claude & GPT models — 5-hour limit');
  assert.strictEqual(claudeGptBucket.utilization, 79, 'Claude/GPT 5-hour utilization ~79%');
  assert.strictEqual(claudeGptBucket.resetsAt, '2026-07-16T23:57:28Z');
  assert.strictEqual(claudeGptBucket.models.length, 3, '3 Claude/GPT models in bucket');
});

test('antigravity: bucketWindows sorts gemini_bucket first, ahead of claude_gpt_bucket', (t) => {
  const models = mapRpcUserStatus(ANTIGRAVITY_FIXTURE);
  const windows = bucketWindows(models);

  assert.strictEqual(windows.length, 2);
  assert.strictEqual(windows[0].key, 'gemini_bucket', 'gemini_bucket sorts first');
  assert.strictEqual(windows[1].key, 'claude_gpt_bucket', 'claude_gpt_bucket sorts second');
});

test('antigravity: bucketWindows does not synthesize weekly windows from 5-hour rows', (t) => {
  const reset5h = '2026-07-17T00:00:00Z';
  const models = [
    {
      label: 'Gemini 3.5 Flash',
      remainingFraction: 0.81,
      resetTime: reset5h,
      weeklyRemainingFraction: 0.93,
    },
    {
      label: 'Claude Sonnet 4.6',
      remainingFraction: 1.0,
      resetTime: reset5h,
      weeklyRemainingFraction: 1.0,
    },
  ];

  const windows = bucketWindows(models);
  assert.strictEqual(windows.length, 2, 'only rows with real quota signatures become windows');
  assert.deepStrictEqual(windows.map((w) => w.key), ['gemini_bucket', 'claude_gpt_bucket']);
  assert.ok(windows.every((w) => !w.key.includes('weekly')), 'no weekly key is emitted');

  assert.strictEqual(windows[0].key, 'gemini_bucket');
  assert.strictEqual(windows[0].label, 'Gemini models — 5-hour limit');
  assert.strictEqual(windows[0].utilization, 19);
  assert.strictEqual(windows[0].resetsAt, reset5h, 'reset is copied from source row');
  assert.strictEqual(windows[1].key, 'claude_gpt_bucket');
  assert.strictEqual(windows[1].utilization, 0);
  assert.strictEqual(windows[1].resetsAt, reset5h, 'reset is copied from source row');
});

test('antigravity: bucketWindows keeps keys unique when one family has multiple source quotas', () => {
  const windows = bucketWindows([
    { label: 'Gemini 3.5 Flash', remainingFraction: 0.8, resetTime: '2026-07-17T00:00:00Z' },
    { label: 'Gemini 3.5 Pro', remainingFraction: 0.6, resetTime: '2026-07-17T01:00:00Z' },
    { label: 'Claude Sonnet 4.6', remainingFraction: 0.5, resetTime: '2026-07-17T02:00:00Z' },
    { label: 'GPT-OSS 120B', remainingFraction: 0.4, resetTime: '2026-07-17T03:00:00Z' },
  ]);

  assert.deepStrictEqual(
    windows.map((window) => window.key),
    ['gemini_bucket', 'gemini_bucket_2', 'claude_gpt_bucket', 'claude_gpt_bucket_2']
  );
  assert.strictEqual(new Set(windows.map((window) => window.key)).size, windows.length);
  assert.strictEqual(windows[1].label, 'Gemini models — additional 5-hour limit');
  assert.strictEqual(windows[3].label, 'Claude & GPT models — additional 5-hour limit');
});

test('antigravity: close but distinct source fractions remain separate quotas', () => {
  const reset = '2026-07-17T00:00:00Z';
  const windows = bucketWindows([
    { label: 'Gemini 3.7 Flash', remainingFraction: 0.80001, resetTime: reset },
    { label: 'Gemini 3.7 Pro', remainingFraction: 0.80004, resetTime: reset },
  ]);

  assert.deepStrictEqual(windows.map((window) => window.key), ['gemini_bucket', 'gemini_bucket_2']);
  assert.deepStrictEqual(windows.map((window) => window.utilization), [20, 20]);
});

test('antigravity: other-family source pools keep a neutral friendly label', () => {
  const [window] = bucketWindows([
    { label: 'Future Model', remainingFraction: 0.5, resetTime: '2026-07-17T00:00:00Z' },
  ]);
  assert.strictEqual(window.key, 'bucket_1');
  assert.strictEqual(window.label, 'Other models — limit 1');
});

test('antigravity: identical quota signatures do not merge separate provider families', () => {
  const sharedReset = '2026-07-17T00:00:00Z';
  const windows = bucketWindows([
    { label: 'Gemini 3.7 Flash', remainingFraction: 1, resetTime: sharedReset },
    { label: 'Claude Sonnet 4.6', remainingFraction: 1, resetTime: sharedReset },
    { label: 'GPT-OSS 120B', remainingFraction: 1, resetTime: sharedReset },
  ]);

  assert.deepStrictEqual(windows.map((window) => window.key), ['gemini_bucket', 'claude_gpt_bucket']);
  assert.deepStrictEqual(windows[0].models, ['Gemini 3.7 Flash']);
  assert.deepStrictEqual(windows[1].models, ['Claude Sonnet 4.6', 'GPT-OSS 120B']);
});

test('antigravity: bucketWindows handles model with quotaInfo but no remainingFraction', (t) => {
  // Per proto3 semantics, missing field = 0
  const models = [
    { label: 'Model A', quotaInfo: {}, resetTime: '2026-07-17T00:00:00Z' },
    { label: 'Model B', remainingFraction: 0.5, resetTime: '2026-07-17T00:00:00Z' },
  ];
  const windows = bucketWindows(models);
  // Model A has no remainingFraction -> treated as 0 remaining -> 100% utilization
  // Model B has 0.5 remaining -> 50% utilization
  // Different signatures, so 2 windows
  assert.strictEqual(windows.length, 2);
});

test('antigravity: bucketWindows clamps utilization 0..100', (t) => {
  const models = [
    { label: 'Underflow', remainingFraction: 1.5, resetTime: '2026-07-17T00:00:00Z' }, // >1 -> (1-1.5)*100 = -50
    { label: 'Overflow', remainingFraction: -0.5, resetTime: '2026-07-17T00:00:00Z' }, // <0 -> (1-(-0.5))*100 = 150
  ];
  const windows = bucketWindows(models);
  assert.strictEqual(windows.length, 2);
  const under = windows.find((w) => w.models.includes('Underflow'));
  const over = windows.find((w) => w.models.includes('Overflow'));
  assert.strictEqual(under.utilization, 0, 'negative utilization clamped to 0');
  assert.strictEqual(over.utilization, 100, 'over-100 utilization clamped to 100');
});

test('antigravity: bucketWindows returns empty for empty input', (t) => {
  const windows = bucketWindows([]);
  assert.deepStrictEqual(windows, []);
});

// ============================================================================
// Tests: walkProto (tolerant protobuf walker)
// ============================================================================

test('antigravity: walkProto on empty buffer returns empty fields', (t) => {
  const buf = Buffer.alloc(0);
  const fields = walkProto(buf);
  assert.deepStrictEqual(fields, []);
});

test('antigravity: walkProto extracts field tags and values', (t) => {
  // Manually build: field 1 (wire 0, varint 100)
  const buf = Buffer.concat([
    tag(1, 0), // field 1, varint wire
    encodeVarint(100),
  ]);
  const fields = walkProto(buf);
  assert.strictEqual(fields.length, 1);
  assert.strictEqual(fields[0].fieldNo, 1);
  assert.strictEqual(fields[0].wire, 0);
  assert.strictEqual(Number(fields[0].value), 100);
});

test('antigravity: walkProto handles truncated varint gracefully', (t) => {
  // Build a truncated varint (starts with high bit set but no continuation byte)
  const buf = Buffer.from([
    0x08, // field 1, wire 0
    0x80, // varint continuation, but no next byte
  ]);
  const fields = walkProto(buf);
  assert.strictEqual(fields.length, 0, 'truncated varint stops parsing');
});

test('antigravity: walkProto stops on unknown wire type', (t) => {
  const buf = Buffer.concat([
    tag(1, 0),
    encodeVarint(123),
    tag(2, 3), // wire type 3 is reserved/unknown
  ]);
  const fields = walkProto(buf);
  assert.strictEqual(fields.length, 1, 'stops after unknown wire type');
  assert.strictEqual(fields[0].fieldNo, 1);
});

// ============================================================================
// Tests: decodeUserStatus (protobuf snapshot in base64)
// ============================================================================

test('antigravity: decodeUserStatus on synthetic proto with 2 models', (t) => {
  const now = Math.floor(Date.now() / 1000);
  const proto = buildSyntheticUserStatusProto([
    {
      label: 'Test Model A',
      remainingFraction: 0.75,
      resetEpochSeconds: now + 3600,
    },
    {
      label: 'Test Model B',
      remainingFraction: 0.25,
      resetEpochSeconds: now + 7200,
    },
  ]);

  // Pad with extra junk to exceed 500-char base64 threshold
  // Base64 encoding expands by ~33%, so need 375+ bytes to get 500+ chars
  const padding = Buffer.alloc(400);
  padding.fill(0xaa);
  const outerMsg = Buffer.concat([proto, padding]);
  const base64 = outerMsg.toString('base64');

  assert.ok(base64.length > 500, 'base64 exceeds 500 chars threshold');

  const result = decodeUserStatus(base64);
  assert.ok(result, 'decoding succeeded');
  assert.strictEqual(result.models.length, 2, 'has 2 models');
  assert.strictEqual(result.models[0].label, 'Test Model A');
  assert.ok(Math.abs(result.models[0].remainingFraction - 0.75) < 0.01, 'fraction within tolerance');
  assert.ok(result.models[0].resetTime, 'reset time extracted');
});

test('antigravity: decodeUserStatus handles nested-envelope vscdb format', (t) => {
  // Regression: recent Antigravity builds wrap the base64 UserStatus snapshot inside a
  // {sentinelKey, {payload}} plain-protobuf envelope, so the base64 layer no longer sits at
  // the top level. This fixture is a sanitized capture of that real on-disk layout (fake
  // name/email, no tokens) and must decode via envelope descent + base64 unwrap. See
  // tests/fixtures/antigravity-userstatus-vscdb.b64.txt.
  const base64 = readFileSync(
    join(__dirname, 'fixtures', 'antigravity-userstatus-vscdb.b64.txt'),
    'utf8'
  ).trim();

  const result = decodeUserStatus(base64);
  assert.ok(result, 'nested-envelope snapshot decodes');
  assert.strictEqual(result.models.length, 4, '4 models decoded from envelope');

  const gemini = result.models.find((m) => m.label === 'Gemini 3.5 Flash (High)');
  assert.ok(gemini, 'gemini model present');
  assert.ok(
    Math.abs(gemini.remainingFraction - 0.681) < 0.001,
    'remainingFraction is the fraction REMAINING, not inverted'
  );
  assert.ok(gemini.resetTime, 'reset time extracted');

  const claude = result.models.find((m) => m.label === 'Claude Sonnet 4.6 (Thinking)');
  assert.ok(claude, 'claude model present');
  assert.ok(Math.abs(claude.remainingFraction - 1.0) < 0.001, 'unused model reads 100% remaining');

  // Decoded shape feeds bucketWindows just like the RPC path.
  const windows = bucketWindows(result.models);
  assert.deepStrictEqual(
    windows.map((w) => w.key),
    ['gemini_bucket', 'claude_gpt_bucket'],
    'vscdb payload exposes only the two source-backed pools'
  );
  assert.strictEqual(windows[0].key, 'gemini_bucket', 'gemini bucket leads');
});

test('antigravity: decodeUserStatus returns null on invalid base64', (t) => {
  const result = decodeUserStatus('!!!not-base64!!!');
  assert.strictEqual(result, null);
});

test('antigravity: decodeUserStatus returns null on empty base64', (t) => {
  const result = decodeUserStatus('');
  assert.strictEqual(result, null);
});

test('antigravity: decodeUserStatus returns null on truncated/garbage bytes', (t) => {
  const result = decodeUserStatus(Buffer.from([0x01, 0x02, 0x03]).toString('base64'));
  assert.strictEqual(result, null, 'garbage bytes yield null');
});

test('antigravity: decodeUserStatus returns null on no field 33 found', (t) => {
  // Create a message without field 33 (e.g., field 32)
  const buf = lenDelim(32, Buffer.alloc(10));
  const padding = Buffer.alloc(500);
  const outerMsg = Buffer.concat([buf, padding]);
  const base64 = outerMsg.toString('base64');

  const result = decodeUserStatus(base64);
  assert.strictEqual(result, null, 'no field 33 -> null');
});

// ============================================================================
// Tests: collectLimits error handling (limited scope)
// ============================================================================

test('antigravity: collectLimits with _resetDiscoveryCache clears cached state', () => {
  // Just verify the cache reset function exists and doesn't throw
  _resetDiscoveryCache();
  // No assertion needed — it's a void cleanup function
  assert.ok(true);
});

// Note: A full collectLimits test that calls the live RPC or reads state.vscdb
// is not included because:
// 1. This CI/test environment may or may not have Antigravity running
// 2. The test must be deterministic and not rely on live process state
// 3. The implementation already has good error handling and discovery logic
//    that is hard to test without mocks or a full integration setup
//
// In a real project with dependency injection or mock-friendly architecture,
// we would test collectLimits by providing a stub context with mocked
// execFile and fs.stat. The current architecture (execFile is called directly)
// makes unit-testing the live path difficult without fixtures.
//
// The vscdb fallback path IS testable though: it takes a real sqlite file path from
// ctx.config.providers.antigravity.vscdbPath, so we can point it at a throwaway
// state.vscdb-shaped file. The RPC attempt ahead of it is expected to fail naturally
// in this environment (no Antigravity language server process to discover), same as
// the pre-existing gemini_bucket/claude_gpt_bucket tests above rely on for other paths.

test('antigravity: collectLimits vscdb fallback reports read-time as capturedAt, preserves file mtime as snapshotAt', async (t) => {
  _resetDiscoveryCache();

  const dir = mkdtempSync(join(tmpdir(), 'antigravity-vscdb-test-'));
  const vscdbPath = join(dir, 'state.vscdb');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const base64 = readFileSync(
    join(__dirname, 'fixtures', 'antigravity-userstatus-vscdb.b64.txt'),
    'utf8'
  ).trim();

  const db = new DatabaseSync(vscdbPath);
  db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
  db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
    'antigravityUnifiedStateSync.userStatus',
    base64
  );
  db.close();

  // Back-date the file's mtime by 3 hours — simulating an IDE that's been closed for a
  // while. The fixed vscdb branch must NOT treat this as staleness (Antigravity's quota
  // hasn't moved because nothing has been consuming it), but it must still remember the
  // real capture time honestly.
  const threeHoursAgo = new Date(Date.now() - 3 * 3600000);
  utimesSync(vscdbPath, threeHoursAgo, threeHoursAgo);

  const before = Date.now();
  const result = await collectLimits({
    config: { providers: { antigravity: { vscdbPath, testForceVscdbFallback: true } } },
  });
  const after = Date.now();

  assert.strictEqual(result.source, 'state_vscdb', 'used the vscdb fallback (no live RPC in this environment)');
  assert.ok(result.windows.length > 0, 'decoded windows from the fixture snapshot');
  assert.deepStrictEqual(
    result.windows.map((w) => w.key),
    ['gemini_bucket', 'claude_gpt_bucket'],
    'vscdb fallback preserves both real pools without inventing weekly windows'
  );

  const capturedAtMs = new Date(result.meta.capturedAt).getTime();
  assert.ok(
    capturedAtMs >= before && capturedAtMs <= after,
    'capturedAt is the READ time (now), not the file mtime, so a closed IDE is not wrongly marked stale'
  );

  const snapshotAtMs = new Date(result.meta.snapshotAt).getTime();
  assert.ok(
    Math.abs(snapshotAtMs - threeHoursAgo.getTime()) < 2000,
    'snapshotAt preserves the real file mtime for honest "as of" display'
  );
  assert.ok(snapshotAtMs < capturedAtMs - 3000000, 'snapshotAt is meaningfully older than capturedAt');
});

// ============================================================================
// Tests: extractCredits (monthly credit pools)
// ============================================================================

test('antigravity: extractCredits on fixture with monthly fields', (t) => {
  const credits = extractCredits(ANTIGRAVITY_FIXTURE);
  assert.ok(credits, 'extracts credits');
  assert.ok(credits.prompt, 'has prompt credits');
  assert.strictEqual(credits.prompt.available, 500, 'prompt.available = 500');
  assert.strictEqual(credits.prompt.monthly, 50000, 'prompt.monthly = 50000');
  assert.ok(credits.flow, 'has flow credits');
  assert.strictEqual(credits.flow.available, 100, 'flow.available = 100');
  assert.strictEqual(credits.flow.monthly, 150000, 'flow.monthly = 150000');
});

test('antigravity: extractCredits handles string numbers (numeric coercion)', (t) => {
  const json = {
    userStatus: {
      planStatus: {
        planInfo: {
          monthlyPromptCredits: '50000',  // string
          monthlyFlowCredits: '150000'
        },
        availablePromptCredits: '500',    // string
        availableFlowCredits: '100'
      }
    }
  };
  const credits = extractCredits(json);
  assert.ok(credits, 'coerces numeric strings');
  assert.strictEqual(credits.prompt.available, 500, 'prompt.available coerced');
  assert.strictEqual(credits.prompt.monthly, 50000, 'prompt.monthly coerced');
});

test('antigravity: extractCredits treats absent available as 0 (proto3)', (t) => {
  const json = {
    userStatus: {
      planStatus: {
        planInfo: {
          monthlyPromptCredits: 50000
          // availablePromptCredits missing (proto3 zero-omission)
        }
        // availableFlowCredits missing
      }
    }
  };
  const credits = extractCredits(json);
  assert.ok(credits, 'extracts with missing available');
  assert.strictEqual(credits.prompt.available, 0, 'absent available = 0');
  // flow is omitted entirely when monthlyFlowCredits is absent
  assert.strictEqual('flow' in credits, false, 'flow omitted when no monthly');
});

test('antigravity: extractCredits returns null when planStatus missing', (t) => {
  const json = { userStatus: {} };
  const credits = extractCredits(json);
  assert.strictEqual(credits, null, 'null when no planStatus');
});

test('antigravity: extractCredits omits pools when monthly missing', (t) => {
  const json = {
    userStatus: {
      planStatus: {
        planInfo: {
          // monthlyPromptCredits missing
          monthlyFlowCredits: 100000
        },
        availablePromptCredits: 500,
        availableFlowCredits: 100
      }
    }
  };
  const credits = extractCredits(json);
  assert.ok(credits, 'extracts some credits');
  assert.strictEqual('prompt' in credits, false, 'prompt omitted when no monthly');
  assert.ok(credits.flow, 'flow included');
  assert.strictEqual(credits.flow.monthly, 100000);
});

test('antigravity: extractCredits returns null when no pools at all', (t) => {
  const json = {
    userStatus: {
      planStatus: {
        planInfo: {
          // no monthly fields
        },
        // no available fields
      }
    }
  };
  const credits = extractCredits(json);
  assert.strictEqual(credits, null, 'null when no pools');
});

test('antigravity: extractCredits handles non-finite numbers', (t) => {
  const json = {
    userStatus: {
      planStatus: {
        planInfo: {
          monthlyPromptCredits: Infinity,  // non-finite
          monthlyFlowCredits: 150000
        },
        availablePromptCredits: 500,
        availableFlowCredits: NaN
      }
    }
  };
  const credits = extractCredits(json);
  // Infinity/NaN should be dropped by toFiniteNumber
  assert.strictEqual('prompt' in credits, false, 'prompt omitted when monthly non-finite');
  assert.ok(credits.flow, 'flow included');
  assert.strictEqual(credits.flow.available, 0, 'NaN available coerced to 0');
});

// ============================================================================
// Tests: parseAntigravityProcesses (binary rename + multiple candidates)
// ============================================================================

test('antigravity: finds the 2.12 language_server binary, not just language_server_macos', () => {
  assert.deepStrictEqual(parseAntigravityProcesses(MODERN_PS_LINE), [
    { pid: 16078, csrf: 'modern-csrf-1' },
  ]);
  // The single-result wrapper must see it too — this is the call discovery makes.
  assert.deepStrictEqual(parsePsOutput(MODERN_PS_LINE), { pid: 16078, csrf: 'modern-csrf-1' });
});

test('antigravity: returns every candidate, -ide build first', () => {
  const psOutput = [
    MODERN_PS_LINE,
    '5678 /old/path/language_server_macos --app_data_dir antigravity-ide --csrf_token ide-csrf-2',
  ].join('\n');
  assert.deepStrictEqual(parseAntigravityProcesses(psOutput), [
    { pid: 5678, csrf: 'ide-csrf-2' },
    { pid: 16078, csrf: 'modern-csrf-1' },
  ]);
});

test("antigravity: ignores another vendor's language server", () => {
  const psOutput = [
    '111 /Applications/Windsurf.app/Contents/Resources/bin/language_server --app_data_dir windsurf --csrf_token nope',
    '222 /somewhere/language_server_macos --csrf_token also-nope',
  ].join('\n');
  assert.deepStrictEqual(parseAntigravityProcesses(psOutput), []);
});

test('antigravity: no processes gives an empty list, never a partial record', () => {
  assert.deepStrictEqual(parseAntigravityProcesses(''), []);
  assert.deepStrictEqual(parseAntigravityProcesses('1234 /path/to/unrelated_binary'), []);
});

// ============================================================================
// Tests: quotaSummaryWindows (the weekly limits)
// ============================================================================

test('antigravity: quota summary yields both 5-hour and both weekly windows', () => {
  const windows = quotaSummaryWindows(QUOTA_SUMMARY_FIXTURE);
  assert.deepStrictEqual(
    windows.map((w) => [w.key, w.utilization, w.resetsAt]),
    [
      ['gemini_bucket', 100, '2026-09-04T02:21:19Z'],
      ['gemini_weekly_bucket', 17, '2026-09-10T21:21:19Z'],
      ['claude_gpt_bucket', 0, '2026-09-04T05:46:16Z'],
      ['claude_gpt_weekly_bucket', 45, '2026-09-05T02:00:10Z'],
    ]
  );
  assert.strictEqual(windows[1].label, 'Gemini models — weekly limit');
  assert.strictEqual(windows[3].label, 'Claude & GPT models — weekly limit');
});

test('antigravity: an omitted remainingFraction is a spent bucket, not free headroom', () => {
  // proto3 JSON drops a zero-valued field. GetUserStatus does exactly this for an
  // exhausted pool (its quotaInfo arrives as resetTime alone), and reading that absence
  // as "untouched" is what reported 3% used while every Gemini call was being refused.
  // The quota summary happens to emit the explicit 0 today, but the same wire format
  // permits the omission, so both readings must land on 100% used.
  const payload = {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [{ bucketId: 'gemini-5h', window: '5h', resetTime: '2026-09-04T02:21:19Z' }],
        },
      ],
    },
  };
  const [gemini5h] = quotaSummaryWindows(payload);
  assert.strictEqual(gemini5h.key, 'gemini_bucket');
  assert.strictEqual(gemini5h.utilization, 100);
});

test('antigravity: quota summary lists each pool member model on its windows', () => {
  const byPool = modelsByPoolFromUserStatus(ANTIGRAVITY_FIXTURE);
  const windows = quotaSummaryWindows(QUOTA_SUMMARY_FIXTURE, byPool);
  const gemini = windows.find((w) => w.key === 'gemini_weekly_bucket');
  const thirdParty = windows.find((w) => w.key === 'claude_gpt_weekly_bucket');
  assert.ok(gemini.models.length > 0);
  assert.ok(gemini.models.every((m) => /gemini/i.test(m)));
  assert.ok(thirdParty.models.every((m) => /claude|gpt/i.test(m)));
});

test('antigravity: an unusable quota payload returns null so the caller can fall back', () => {
  assert.strictEqual(quotaSummaryWindows(null), null);
  assert.strictEqual(quotaSummaryWindows({}), null);
  assert.strictEqual(quotaSummaryWindows({ response: { groups: [] } }), null);
  assert.strictEqual(quotaSummaryWindows({ response: { groups: [{ buckets: [] }] } }), null);
});

// ============================================================================
// Tests: inputs for weekly quota attribution
// ============================================================================

test('antigravity: the selected model resolves from its placeholder id to a label', () => {
  const configs = ANTIGRAVITY_FIXTURE.userStatus.cascadeModelConfigData.clientModelConfigs;
  const target = configs[2];
  const json = {
    userStatus: {
      cascadeModelConfigData: {
        clientModelConfigs: configs,
        defaultOverrideModelConfig: { modelOrAlias: { model: target.modelOrAlias.model } },
      },
    },
  };
  assert.strictEqual(selectedModelLabel(json), target.label);
});

test('antigravity: an unresolvable selection is null, never a guess', () => {
  const configs = ANTIGRAVITY_FIXTURE.userStatus.cascadeModelConfigData.clientModelConfigs;
  assert.strictEqual(selectedModelLabel(ANTIGRAVITY_FIXTURE), null); // fixture has no override
  assert.strictEqual(selectedModelLabel(null), null);
  assert.strictEqual(
    selectedModelLabel({
      userStatus: {
        cascadeModelConfigData: {
          clientModelConfigs: configs,
          defaultOverrideModelConfig: { modelOrAlias: { model: 'MODEL_THAT_IS_NOT_OFFERED' } },
        },
      },
    }),
    null
  );
});

test('antigravity: weekly pool fractions keep full precision, unlike the rounded windows', () => {
  const pools = weeklyPoolFractions(QUOTA_SUMMARY_FIXTURE);
  assert.deepStrictEqual(Object.keys(pools).sort(), ['claude_gpt', 'gemini']);
  assert.strictEqual(pools.gemini.remaining, 0.8295369);
  assert.strictEqual(pools.gemini.resetsAt, '2026-09-10T21:21:19Z');
  assert.strictEqual(pools.claude_gpt.remaining, 0.55142707);
  assert.deepStrictEqual(weeklyPoolFractions(null), {});
});

test('antigravity: a model label maps to the pool whose limit it draws on', () => {
  assert.strictEqual(poolForLabel('Gemini 3.8 Flash (High)'), 'gemini');
  assert.strictEqual(poolForLabel('Claude Opus 4.6 (Thinking)'), 'claude_gpt');
  assert.strictEqual(poolForLabel('GPT-OSS 120B (Medium)'), 'claude_gpt');
  assert.strictEqual(poolForLabel('Something Else'), 'other');
});

test('Antigravity catalog preserves Hydrogen and Argon alongside Flash', async () => {
  const { modelsByPoolFromUserStatus } = await import('../collector/providers/antigravity.js');
  const result = modelsByPoolFromUserStatus({userStatus:{cascadeModelConfigData:{clientModelConfigs:[
    {label:'Gemini 4 Hydrogen (Medium)'},{label:'Gemini 4 Argon (High)'},{label:'Gemini 3.8 Flash (Low)'}
  ]}}});
  assert.deepEqual(result.gemini,['Gemini 4 Hydrogen (Medium)','Gemini 4 Argon (High)','Gemini 3.8 Flash (Low)']);
});

test('Antigravity live CLI model catalog handles Hydrogen without reading credentials', async () => {
  const { parseCliModels } = await import('../collector/providers/antigravity.js');
  assert.deepEqual(parseCliModels('Fetching available models...\ngemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\ngemini-4-argon-high\tGemini 4 Argon (High)\ninvalid'), ['Gemini 4 Hydrogen (Medium)','Gemini 4 Argon (High)']);
});
