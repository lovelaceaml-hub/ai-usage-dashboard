// The collector's own read routes refuse a foreign Host and cross-site
// requests, the same rule the Results and Lane Planner routes already use
// (2026-11-03 review, refactor #1: DNS rebinding could read /api/sessions).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer } from '../collector/lib/http-server.js';
import { makeTempDb } from './fixtures/results/fixture.mjs';

async function withServer(fn, extraConfig = {}) {
  const t = makeTempDb();
  const config = { port: 0, dataDir: t.dir, providers: {}, ...extraConfig };
  const server = await startServer({ config, db: t.db, getStatus: () => ({ schemaVersion: 1, providers: {} }) });
  const { port } = /** @type {any} */ (server.address());
  try {
    await fn(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    t.cleanup();
  }
}

function request(port, { method = 'GET', path = '/api/status', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* not JSON */ }
          resolve({ status: res.statusCode, body: json });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

const READ_ROUTES = ['/api/status', '/api/history?days=7', '/api/sessions?days=7&limit=5', '/api/peak-hours?days=7', '/api/advisor', '/api/performance?days=7'];

test('read routes answer the local host, localhost and the Tailscale name', async () => {
  await withServer(async (port) => {
    for (const path of READ_ROUTES) {
      const local = await request(port, { path });
      assert.notEqual(local.status, 403, `${path} on 127.0.0.1`);
      const lh = await request(port, { path, headers: { host: `localhost:${port}` } });
      assert.notEqual(lh.status, 403, `${path} on localhost`);
    }
    const ts = await request(port, { headers: { host: `anthonys-macbook-pro.tailb0b3c2.ts.net:${port}` } });
    assert.equal(ts.status, 200);
  });
});

test('read routes refuse a foreign Host (DNS rebinding) and a cross-site request', async () => {
  await withServer(async (port) => {
    for (const path of READ_ROUTES) {
      const foreign = await request(port, { path, headers: { host: 'evil.example:80' } });
      assert.equal(foreign.status, 403, path);
      assert.deepEqual(foreign.body, { error: 'host not allowed' });
      const cross = await request(port, { path, headers: { 'sec-fetch-site': 'cross-site' } });
      assert.equal(cross.status, 403, path);
      assert.deepEqual(cross.body, { error: 'cross-site request blocked' });
    }
  });
});

test('extra hosts from config.lanePlanner.allowedHosts are accepted (for the phone widget)', async () => {
  await withServer(async (port) => {
    const res = await request(port, { headers: { host: '100.64.0.9:8990' } });
    assert.equal(res.status, 200);
  }, { lanePlanner: { allowedHosts: ['100.64.0.9:8990'] } });
});

test('POST /api/test-notification needs the mutation guard', async () => {
  await withServer(async (port) => {
    const bare = await request(port, { method: 'POST', path: '/api/test-notification' });
    assert.equal(bare.status, 403);
    const ok = await request(port, {
      method: 'POST',
      path: '/api/test-notification',
      headers: { 'content-type': 'application/json', 'x-lane-planner': '1' },
    });
    assert.equal(ok.status, 501); // guarded through; the hook is still unwired
  });
});
