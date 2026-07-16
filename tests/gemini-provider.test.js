// @ts-check
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Gemini provider tests. These test the parsing and error-handling logic
 * with mock data — no real API calls are made.
 */

// -- collectLimits tests require mocking ctx.secrets.readFile and fetch.
// Since we can't easily mock node-global fetch in this zero-dep setup,
// we test the pure helper functions by importing the module and verifying
// the exported contract.

test('gemini: collectEvents returns empty', async () => {
  const { collectEvents } = await import('../collector/providers/gemini.js');
  const result = await collectEvents({}, {});
  assert.deepStrictEqual(result, { events: [], cursors: {} });
});

test('gemini: collectLimits throws auth on missing credentials file', async () => {
  const { collectLimits } = await import('../collector/providers/gemini.js');
  const ctx = {
    secrets: {
      readFile: () => { throw new Error('ENOENT'); },
    },
  };
  await assert.rejects(
    () => collectLimits(ctx),
    (err) => {
      assert.strictEqual(err.kind, 'auth');
      assert.ok(err.message.includes('could not read'));
      return true;
    }
  );
});

test('gemini: collectLimits throws format on invalid JSON', async () => {
  const { collectLimits } = await import('../collector/providers/gemini.js');
  const ctx = {
    secrets: {
      readFile: () => 'not valid json {{{',
    },
  };
  await assert.rejects(
    () => collectLimits(ctx),
    (err) => {
      assert.strictEqual(err.kind, 'format');
      assert.ok(err.message.includes('not valid JSON'));
      return true;
    }
  );
});

test('gemini: collectLimits throws auth on missing access_token', async () => {
  const { collectLimits } = await import('../collector/providers/gemini.js');
  const ctx = {
    secrets: {
      readFile: () => JSON.stringify({ expiry_date: Date.now() + 100000 }),
    },
  };
  await assert.rejects(
    () => collectLimits(ctx),
    (err) => {
      assert.strictEqual(err.kind, 'auth');
      assert.ok(err.message.includes('no access_token'));
      return true;
    }
  );
});

test('gemini: collectLimits throws auth on expired token', async () => {
  const { collectLimits } = await import('../collector/providers/gemini.js');
  const ctx = {
    secrets: {
      readFile: () => JSON.stringify({
        access_token: 'test-token',
        expiry_date: Date.now() - 10000, // expired
      }),
    },
  };
  await assert.rejects(
    () => collectLimits(ctx),
    (err) => {
      assert.strictEqual(err.kind, 'auth');
      assert.ok(err.message.includes('expired'));
      return true;
    }
  );
});
