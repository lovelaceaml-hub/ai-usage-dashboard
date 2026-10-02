// Route tests for GET /api/results and PUT /api/results/prices, against a
// real collector HTTP server on an ephemeral port with a temp data directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../collector/lib/http-server.js';
import { clearResultsCache, resultsCacheSize } from '../collector/results/api.js';
import { LEDGER_FIXTURE, MODEL_WEIGHTS, makeTempDb } from './fixtures/results/fixture.mjs';

/**
 * Starts a server on an ephemeral port over a seeded temp database. The
 * fixture ledger's rows are in September 2026, so the 90-day window is used
 * when a test needs rows to be present.
 */
async function withServer(fn, existing) {
  const t = existing || makeTempDb();
  const config = {
    port: 0,
    dataDir: t.dir,
    providers: {},
    modelWeights: MODEL_WEIGHTS,
    results: { ledgerPath: LEDGER_FIXTURE },
  };
  clearResultsCache();
  const server = await startServer({ config, db: t.db, getStatus: () => ({}) });
  const { port } = /** @type {any} */ (server.address());
  try {
    await fn({ port, dir: t.dir, db: t.db });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (!existing) t.cleanup();
  }
}

/** Raw HTTP request so the test controls every header, including Host. */
function request(port, { method = 'GET', path = '/api/results', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* not JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, body: json, text: data });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

const PUT_HEADERS = { 'content-type': 'application/json', 'x-lane-planner': '1' };
const putPrices = (port, body, headers = PUT_HEADERS) =>
  request(port, { method: 'PUT', path: '/api/results/prices', headers, body });

test('GET /api/results: settled shape with defaults (days=30, project=all)', async () => {
  await withServer(async ({ port }) => {
    const res = await request(port);
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    const b = res.body;
    for (const key of ['generatedAt', 'window', 'prices', 'helperJobs', 'chats', 'projects']) assert.ok(key in b, key);
    assert.equal(b.window.days, 30);
    assert.deepEqual(
      { claude: b.prices.claude, codex: b.prices.codex, antigravity: b.prices.antigravity, source: b.prices.source },
      { claude: 200, codex: 100, antigravity: 19.99, source: 'default' }
    );
    assert.ok(Array.isArray(b.helperJobs.groups));
    for (const key of ['tokens', 'effort', 'duration']) assert.equal(typeof b.helperJobs.notRecorded[key], 'number');
    assert.equal(typeof b.helperJobs.skippedRows, 'number');
    assert.ok(Array.isArray(b.chats.rows));
    assert.ok(b.projects.includes('Secret Client Co'), 'no project is hidden');
  });
});

test('GET /api/results: days outside 7/30/90 falls back to 30; days=90 is honored', async () => {
  await withServer(async ({ port }) => {
    assert.equal((await request(port, { path: '/api/results?days=5' })).body.window.days, 30);
    assert.equal((await request(port, { path: '/api/results?days=abc' })).body.window.days, 30);
    const ninety = await request(port, { path: '/api/results?days=90' });
    assert.equal(ninety.body.window.days, 90);
  });
});

test('GET /api/results: project filter accepts every listed project and refuses unknown names with a plain JSON error', async () => {
  await withServer(async ({ port }) => {
    const res = await request(port, { path: '/api/results?days=90&project=nope' });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'unknown project' });
    const ok = await request(port, { path: '/api/results?days=90&project=gamma' });
    assert.equal(ok.status, 200);
    const work = await request(port, { path: `/api/results?days=90&project=${encodeURIComponent('Secret Client Co')}` });
    assert.equal(work.status, 200);
  });
});

test('GET /api/results: no section, dispatch id or note text in the body', async () => {
  await withServer(async ({ port }) => {
    for (const days of [7, 30, 90]) {
      const res = await request(port, { path: `/api/results?days=${days}` });
      for (const secret of ['SECRET-SECTION-TEXT', 'SECRET-NOTE', 'acme-secret-dispatch']) {
        assert.ok(!res.text.includes(secret), `${secret} leaked at days=${days}`);
      }
    }
  });
});

test('GET /api/results: read guard refuses a foreign Host and a cross-site request', async () => {
  await withServer(async ({ port }) => {
    const foreign = await request(port, { headers: { host: 'evil.example:80' } });
    assert.equal(foreign.status, 403);
    assert.deepEqual(foreign.body, { error: 'host not allowed' });
    const cross = await request(port, { headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(cross.status, 403);
    assert.equal((await request(port, { method: 'POST' })).status, 405);
  });
});

test('GET /api/results: second request inside a minute is served from the cache', async () => {
  await withServer(async ({ port }) => {
    const a = await request(port, { path: '/api/results?days=90' });
    const b = await request(port, { path: '/api/results?days=90' });
    assert.equal(a.body.generatedAt, b.body.generatedAt);
  });
});

test('PUT /api/results/prices: guard matches the Lane Planner write guard', async () => {
  await withServer(async ({ port }) => {
    const valid = { claude: 150, codex: 50, antigravity: 20 };
    const noHeader = await putPrices(port, valid, { 'content-type': 'application/json' });
    assert.equal(noHeader.status, 403);
    assert.deepEqual(noHeader.body, { error: 'missing X-Lane-Planner header' });
    assert.equal((await putPrices(port, valid, { 'x-lane-planner': '1', 'content-type': 'text/plain' })).status, 403);
    assert.equal((await putPrices(port, valid, { ...PUT_HEADERS, origin: 'http://evil.example' })).status, 403);
    assert.equal((await putPrices(port, valid, { ...PUT_HEADERS, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await putPrices(port, valid, { ...PUT_HEADERS, host: 'evil.example' })).status, 403);
    const withCharset = await putPrices(port, valid, { 'content-type': 'application/json; charset=utf-8', 'x-lane-planner': '1', origin: `http://127.0.0.1:${port}` });
    assert.equal(withCharset.status, 200);
    assert.equal((await request(port, { method: 'GET', path: '/api/results/prices' })).status, 405);
  });
});

test('PUT /api/results/prices: out-of-range, non-numeric, missing and unknown values are refused', async () => {
  await withServer(async ({ port, dir }) => {
    const bad = [
      { claude: -1, codex: 100, antigravity: 20 },
      { claude: 10001, codex: 100, antigravity: 20 },
      { claude: '200', codex: 100, antigravity: 20 },
      { claude: null, codex: 100, antigravity: 20 },
      { codex: 100, antigravity: 20 },
      { claude: 200, codex: 100, antigravity: 20, extra: 1 },
      [200, 100, 20],
    ];
    for (const body of bad) {
      const res = await putPrices(port, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(typeof res.body.error, 'string');
    }
    const notJson = await putPrices(port, '{not json');
    assert.equal(notJson.status, 400);
    assert.deepEqual(notJson.body, { error: 'invalid JSON body' });
    assert.equal(fs.existsSync(join(dir, 'subscription-prices.json')), false, 'nothing written');
    const edges = await putPrices(port, { claude: 0, codex: 10000, antigravity: 19.99 });
    assert.equal(edges.status, 200);
  });
});

test('PUT /api/results/prices: clears the cache at once and survives a collector restart', async () => {
  const t = makeTempDb();
  try {
    await withServer(async ({ port, dir }) => {
      const before = await request(port, { path: '/api/results?days=90' });
      assert.equal(before.body.prices.claude, 200);
      const put = await putPrices(port, { claude: 120, codex: 80, antigravity: 25 });
      assert.equal(put.status, 200);
      assert.deepEqual(
        { claude: put.body.claude, codex: put.body.codex, antigravity: put.body.antigravity, source: put.body.source },
        { claude: 120, codex: 80, antigravity: 25, source: 'edited' }
      );
      const after = await request(port, { path: '/api/results?days=90' });
      assert.equal(after.body.prices.claude, 120, 'the cached response was dropped');
      assert.notEqual(after.body.generatedAt, undefined);
      const saved = JSON.parse(fs.readFileSync(join(dir, 'subscription-prices.json'), 'utf8'));
      assert.equal(saved.codex, 80);
      const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
      assert.deepEqual(leftovers, [], 'atomic write leaves no temp file');
    }, t);
    // A brand new server over the same data directory: the saved prices load.
    await withServer(async ({ port }) => {
      const res = await request(port, { path: '/api/results' });
      assert.equal(res.body.prices.claude, 120);
      assert.equal(res.body.prices.antigravity, 25);
      assert.equal(res.body.prices.source, 'edited');
    }, t);
  } finally {
    t.cleanup();
  }
});

test('cache: shared work is reused across projects; an error is never cached', async () => {
  await withServer(async ({ port }) => {
    assert.equal(resultsCacheSize(), 0);
    await request(port, { path: '/api/results?days=90' });
    assert.equal(resultsCacheSize(), 2, 'one shared entry for days=90 plus the response');
    const gamma = await request(port, { path: '/api/results?days=90&project=gamma' });
    assert.equal(gamma.status, 200);
    assert.equal(resultsCacheSize(), 3, 'the shared work for days=90 was reused');
    const all = await request(port, { path: '/api/results?days=90' });
    assert.deepEqual(gamma.body.chats, all.body.chats);
    const bad = await request(port, { path: '/api/results?days=90&project=nope' });
    assert.equal(bad.status, 400);
    assert.equal(resultsCacheSize(), 3, 'the 400 was not cached');
  });
});
