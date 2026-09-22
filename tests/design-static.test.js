import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb, setMeta } from '../collector/lib/db.js';
import { startServer } from '../collector/lib/http-server.js';

const config = {
  port: 0,
  providers: { claude: { enabled: true }, codex: { enabled: true } },
  providerPeakWindows: {}
};

async function withServer() {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'design-test-'));
  const db = openDb(join(tmpDir, 'test.db'));
  setMeta(db, 'hourly_backfill_v1', 'seeded'); // skip backfill on startup
  const server = await startServer({ config, db, getStatus: () => ({}) });
  const { port } = /** @type {any} */ (server.address());
  const get = async (path) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: res.status, contentType: res.headers.get('content-type'), body: await res.text() };
  };
  const cleanup = () =>
    new Promise((resolve) => {
      server.close(() => {
        try { db.close(); } catch { /* ignore */ }
        rmSync(tmpDir, { recursive: true, force: true });
        resolve(undefined);
      });
    });
  return { get, cleanup };
}

test('/design/ serves tokens.css and component CSS with correct content-type', async () => {
  const { get, cleanup } = await withServer();
  try {
    const tokens = await get('/design/tokens.css');
    assert.strictEqual(tokens.status, 200, 'tokens.css served');
    assert.match(tokens.contentType, /text\/css/, 'css content-type');
    assert.ok(tokens.body.length > 0, 'tokens.css non-empty');

    const comp = await get('/design/components/limit-gauge/component.css');
    assert.strictEqual(comp.status, 200, 'component css served');
    assert.match(comp.contentType, /text\/css/);
  } finally {
    await cleanup();
  }
});

test('/design/ rejects path traversal and non-whitelisted extensions', async () => {
  const { get, cleanup } = await withServer();
  try {
    // Encoded traversal out of design/ must not escape to config.json.
    const escape = await get('/design/%2e%2e/config/config.json');
    assert.strictEqual(escape.status, 404, 'traversal blocked');

    // Extension not in the whitelist (e.g. .DS_Store) is refused.
    const dotfile = await get('/design/.DS_Store');
    assert.strictEqual(dotfile.status, 404, 'non-whitelisted extension refused');

    const missing = await get('/design/does-not-exist.css');
    assert.strictEqual(missing.status, 404, 'missing file 404s');
  } finally {
    await cleanup();
  }
});

test('static files are served with Cache-Control: no-cache, API responses keep no-store', async () => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'design-test-'));
  const db = openDb(join(tmpDir, 'test.db'));
  setMeta(db, 'hourly_backfill_v1', 'seeded'); // skip backfill on startup
  const server = await startServer({ config, db, getStatus: () => ({}) });
  const { port } = /** @type {any} */ (server.address());
  try {
    for (const file of ['/lane-planner/app.js', '/lane-planner/style.css', '/design/tokens.css']) {
      const res = await fetch(`http://127.0.0.1:${port}${file}`);
      await res.text();
      assert.strictEqual(res.status, 200, `${file} served`);
      assert.strictEqual(res.headers.get('cache-control'), 'no-cache', `${file} Cache-Control`);
    }
    const api = await fetch(`http://127.0.0.1:${port}/api/status`);
    await api.text();
    assert.strictEqual(api.headers.get('cache-control'), 'no-store', 'API Cache-Control');
  } finally {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    try { db.close(); } catch { /* ignore */ }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
