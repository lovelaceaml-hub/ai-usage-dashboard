import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb, setMeta } from '../collector/lib/db.js';
import { startServer } from '../collector/lib/http-server.js';

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const baseConfig = {
  port: 0, // ephemeral: the OS assigns a free port
  providers: {
    claude: { enabled: true },
    codex: { enabled: true },
    gemini: { enabled: false }
  },
  // comment key must be stripped from the echoed providerPeakWindows
  providerPeakWindows: { comment: 'empty on purpose' }
};

/** Local YYYY-MM-DD for `daysAgo` days before now (mirrors db.js local-day math). */
function localDayOffset(daysAgo) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${da}`;
}

/** Day-of-week for a YYYY-MM-DD string, parsed as a LOCAL date. */
function dowOf(dayStr) {
  const [y, m, d] = dayStr.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

/**
 * Open a temp db, seed hourly_rollups directly (guarding off the backfill so it
 * survives startup), start the server on an ephemeral port, and return helpers.
 */
async function withServer(seed) {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'peak-test-'));
  const db = openDb(join(tmpDir, 'test.db'));
  // Set the backfill guard so startServer's one-time backfill is a no-op and
  // does not wipe the rows we seed directly.
  setMeta(db, 'hourly_backfill_v1', 'seeded-by-test');
  seed(db);
  const server = await startServer({ config: baseConfig, db, getStatus: () => ({}) });
  const { port } = /** @type {any} */ (server.address());
  const get = async (path) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: res.status, body: await res.json() };
  };
  const cleanup = () =>
    new Promise((resolve) => {
      server.close(() => {
        try { db.close(); } catch { /* ignore */ }
        rmSync(tmpDir, { recursive: true, force: true });
        resolve(undefined);
      });
    });
  return { get, cleanup, port };
}

function insertHourly(db, day, hour, provider, tokens, weighted) {
  db.prepare(
    `INSERT INTO hourly_rollups (day, hour, provider, tokens, weighted) VALUES (?, ?, ?, ?, ?)`
  ).run(day, hour, provider, tokens, weighted);
}

test('/api/peak-hours: shape, timezone, providers, stripped providerPeakWindows', async () => {
  const day = localDayOffset(2);
  const { get, cleanup } = await withServer((db) => {
    insertHourly(db, day, 12, 'claude', 100, 200);
    insertHourly(db, day, 9, 'codex', 50, 50);
  });
  try {
    const { status, body } = await get('/api/peak-hours');
    assert.strictEqual(status, 200);
    assert.strictEqual(body.days, 90, 'default days = 90');
    assert.strictEqual(typeof body.timezone, 'string');
    assert.ok(body.timezone.length > 0, 'timezone reported');
    assert.ok(typeof body.generatedAt === 'string', 'generatedAt is ISO string');
    assert.deepStrictEqual(body.providerPeakWindows, {}, 'comment key stripped -> {}');

    for (const p of ['claude', 'codex']) {
      const prov = body.providers[p];
      assert.ok(prov, `provider ${p} present`);
      assert.strictEqual(prov.tokens.length, 7, `${p} grid has 7 rows`);
      assert.strictEqual(prov.weighted.length, 7, `${p} weighted has 7 rows`);
      for (let r = 0; r < 7; r++) {
        assert.strictEqual(prov.tokens[r].length, 24, `${p} row ${r} has 24 cols`);
        assert.strictEqual(prov.weighted[r].length, 24, `${p} weighted row ${r} 24 cols`);
      }
      assert.ok(Array.isArray(prov.topFrames), `${p} has topFrames array`);
    }

    // gemini is disabled -> not present
    assert.strictEqual(body.providers.gemini, undefined, 'disabled provider omitted');
  } finally {
    await cleanup();
  }
});

test('/api/peak-hours: buckets into the correct day-of-week x hour cell', async () => {
  const day = localDayOffset(3);
  const dow = dowOf(day);
  const { get, cleanup } = await withServer((db) => {
    insertHourly(db, day, 20, 'claude', 2000, 1000);
  });
  try {
    const { body } = await get('/api/peak-hours');
    const c = body.providers.claude;
    assert.strictEqual(c.weighted[dow][20], 1000, 'weighted lands in [dow][20]');
    assert.strictEqual(c.tokens[dow][20], 2000, 'tokens lands in [dow][20]');
    assert.strictEqual(c.totalWeighted, 1000, 'totalWeighted');
    assert.strictEqual(c.totalTokens, 2000, 'totalTokens');
    // every other cell is zero
    assert.strictEqual(c.weighted[(dow + 1) % 7][20], 0, 'other dow untouched');
    assert.strictEqual(c.weighted[dow][21], 0, 'other hour untouched');
  } finally {
    await cleanup();
  }
});

test('/api/peak-hours: topFrames merges contiguous heavy hours and ranks by weighted', async () => {
  const day = localDayOffset(2);
  const dow = dowOf(day);
  const { get, cleanup } = await withServer((db) => {
    // heavy contiguous block 20-22 (1000 each) + isolated heavy hour 4 (1000)
    for (const h of [20, 21, 22]) insertHourly(db, day, h, 'claude', 2000, 1000);
    insertHourly(db, day, 4, 'claude', 2000, 1000);
    // light hours 0-3 (10 each) stay below the 1.5x-mean threshold
    for (const h of [0, 1, 2, 3]) insertHourly(db, day, h, 'claude', 20, 10);
  });
  try {
    const { body } = await get('/api/peak-hours');
    const frames = body.providers.claude.topFrames;
    assert.strictEqual(frames.length, 2, 'exactly two heavy blocks');

    // ranked by weighted desc: [20-22] (3000) then [4-4] (1000)
    const top = frames[0];
    assert.strictEqual(top.dow, dow);
    assert.strictEqual(top.startHour, 20);
    assert.strictEqual(top.endHour, 22, 'endHour is inclusive');
    assert.strictEqual(top.weighted, 3000);
    assert.strictEqual(top.label, `${DOW_LABELS[dow]} 8-10 PM`);
    assert.ok(Math.abs(top.shareOfWeek - 3000 / 4040) < 1e-9, 'shareOfWeek fraction');

    const second = frames[1];
    assert.strictEqual(second.startHour, 4);
    assert.strictEqual(second.endHour, 4, 'single-hour block');
    assert.strictEqual(second.weighted, 1000);
    assert.strictEqual(second.label, `${DOW_LABELS[dow]} 4-5 AM`, 'single hour reads start..start+1');
  } finally {
    await cleanup();
  }
});

test('/api/peak-hours: days param clamps to > 0 and defaults to 90', async () => {
  const day = localDayOffset(1);
  const { get, cleanup } = await withServer((db) => {
    insertHourly(db, day, 10, 'claude', 100, 100);
  });
  try {
    assert.strictEqual((await get('/api/peak-hours?days=7')).body.days, 7, 'honors valid days');
    assert.strictEqual((await get('/api/peak-hours?days=0')).body.days, 90, '0 -> default 90');
    assert.strictEqual((await get('/api/peak-hours?days=-5')).body.days, 90, 'negative -> 90');
    assert.strictEqual((await get('/api/peak-hours?days=abc')).body.days, 90, 'NaN -> 90');
    assert.strictEqual((await get('/api/peak-hours')).body.days, 90, 'absent -> 90');
    assert.strictEqual((await get('/api/peak-hours?days=3.9')).body.days, 3, 'floors fractional');
  } finally {
    await cleanup();
  }
});
