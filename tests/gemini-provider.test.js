import test from 'node:test';
import assert from 'node:assert';
import { parseQuotaResponse, getParseErrors, collectEvents } from '../collector/providers/gemini.js';

test('gemini.parseQuotaResponse maps buckets to windows', (t) => {
  const body = {
    userQuota: {
      quotaBuckets: [
        {
          modelId: 'gemini-2.5-flash',
          remainingFraction: 0.85,
          resetTime: '2026-07-16T12:00:00Z',
        },
        {
          modelId: 'gemini-2.5-pro',
          remainingFraction: 0.40,
          resetTime: '2026-07-16T18:00:00Z',
        },
      ],
    },
  };

  const result = parseQuotaResponse(body);
  assert.strictEqual(result.source, 'quota_api', 'source is quota_api');
  assert.strictEqual(result.windows.length, 2, 'two windows from two buckets');

  const flash = result.windows[0];
  assert.strictEqual(flash.key, 'gemini-2.5-flash', 'key is modelId');
  assert.ok(flash.label.includes('Flash'), 'label includes Flash');
  assert.ok(Math.abs(flash.utilization - 15) < 0.01, 'utilization = (1 - 0.85) * 100 = 15');
  assert.strictEqual(flash.resetsAt, '2026-07-16T12:00:00Z', 'resetsAt preserved');

  const pro = result.windows[1];
  assert.strictEqual(pro.key, 'gemini-2.5-pro', 'key is modelId');
  assert.ok(Math.abs(pro.utilization - 60) < 0.01, 'utilization = (1 - 0.40) * 100 = 60');
  assert.strictEqual(pro.resetsAt, '2026-07-16T18:00:00Z', 'resetsAt preserved');
});

test('gemini.parseQuotaResponse handles fully consumed bucket', (t) => {
  const body = {
    userQuota: {
      quotaBuckets: [
        {
          modelId: 'gemini-2.5-pro',
          remainingFraction: 0,
          resetTime: '2026-07-16T18:00:00Z',
        },
      ],
    },
  };

  const result = parseQuotaResponse(body);
  assert.strictEqual(result.windows.length, 1);
  assert.ok(Math.abs(result.windows[0].utilization - 100) < 0.01, '0 remaining = 100% utilization');
});

test('gemini.parseQuotaResponse handles empty buckets array', (t) => {
  const body = { userQuota: { quotaBuckets: [] } };
  const result = parseQuotaResponse(body);
  assert.strictEqual(result.windows.length, 0, 'empty buckets = zero windows');
  assert.strictEqual(result.source, 'quota_api');
});

test('gemini.parseQuotaResponse handles missing quotaBuckets', (t) => {
  const body = { userQuota: {} };
  const result = parseQuotaResponse(body);
  assert.strictEqual(result.windows.length, 0, 'missing buckets = zero windows');
});

test('gemini.parseQuotaResponse handles null body', (t) => {
  const result = parseQuotaResponse(null);
  assert.strictEqual(result.windows.length, 0);
  assert.strictEqual(result.source, 'quota_api');
});

test('gemini.parseQuotaResponse throws on non-array quotaBuckets', (t) => {
  const body = { userQuota: { quotaBuckets: 'not-an-array' } };
  assert.throws(
    () => parseQuotaResponse(body),
    (err) => err.name === 'ProviderError' && err.kind === 'format',
    'throws ProviderError(format) for bad shape'
  );
});

test('gemini.parseQuotaResponse skips buckets without remainingFraction', (t) => {
  getParseErrors(); // reset counter
  const body = {
    userQuota: {
      quotaBuckets: [
        { modelId: 'gemini-2.5-flash', remainingFraction: 0.5, resetTime: '2026-07-16T12:00:00Z' },
        { modelId: 'gemini-2.5-pro' },  // missing remainingFraction
        null,                             // null bucket
      ],
    },
  };

  const result = parseQuotaResponse(body);
  assert.strictEqual(result.windows.length, 1, 'only one valid window');
  const errors = getParseErrors();
  assert.strictEqual(errors, 2, 'two parse errors counted (null + missing fraction)');
});

test('gemini.parseQuotaResponse handles missing resetTime', (t) => {
  const body = {
    userQuota: {
      quotaBuckets: [
        { modelId: 'gemini-2.5-flash', remainingFraction: 0.7 },
      ],
    },
  };

  const result = parseQuotaResponse(body);
  assert.strictEqual(result.windows[0].resetsAt, null, 'missing resetTime becomes null');
  assert.ok(Math.abs(result.windows[0].utilization - 30) < 0.01, 'utilization still correct');
});

test('gemini.parseQuotaResponse handles missing modelId', (t) => {
  const body = {
    userQuota: {
      quotaBuckets: [
        { remainingFraction: 0.5, resetTime: '2026-07-16T12:00:00Z' },
      ],
    },
  };

  const result = parseQuotaResponse(body);
  assert.strictEqual(result.windows[0].key, 'unknown', 'missing modelId becomes "unknown"');
  assert.strictEqual(result.windows[0].label, 'Unknown model', 'missing modelId gets fallback label');
});

test('gemini.getParseErrors resets counter', (t) => {
  // Trigger some errors
  parseQuotaResponse({
    userQuota: {
      quotaBuckets: [null, { modelId: 'x' }],
    },
  });

  const count1 = getParseErrors();
  assert.ok(count1 > 0, 'getParseErrors returns error count');

  const count2 = getParseErrors();
  assert.strictEqual(count2, 0, 'counter reset after read');
});

test('gemini.collectEvents returns empty', async (t) => {
  const ctx = { config: {} };
  const cursorStore = { get: () => null, save: () => {} };
  const result = await collectEvents(ctx, cursorStore);
  assert.deepStrictEqual(result.events, [], 'no events in v1');
  assert.deepStrictEqual(result.cursors, {}, 'no cursors in v1');
});
