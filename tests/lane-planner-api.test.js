import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, setMeta } from '../collector/lib/db.js';
import { startServer } from '../collector/lib/http-server.js';
import {
  stripQuotes,
  parseLaneFrontMatter,
  parseLogFileName,
  extractBoardUrl,
} from '../collector/lib/lane-planner-api.js';

const FIXTURES_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'lane-planner');

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// Every mutating route (POST, PUT, DELETE) requires these two headers.
// Without both, the request never reaches the route handler at all.
const MUT_HEADERS = { 'Content-Type': 'application/json', 'X-Lane-Planner': '1' };

// Two tests use the real Mac setup: the default fence roots under ~/Projects and
// the installed record tree script. Where those paths are absent (a cloud
// container or CI), they skip with this reason instead of failing; on the Mac
// they run exactly as before. Paths match DEFAULT_FENCE and
// DEFAULT_RUN_TREE_SCRIPT in collector/lib/lane-planner-api.js.
const MAC_PROJECTS_DIR = '/Users/anthony/Projects';
const MAC_RUN_TREE_SCRIPT = '/Users/anthony/.claude/scripts/new-run-tree.sh';
const SKIP_NO_MAC_PROJECTS = fs.existsSync(MAC_PROJECTS_DIR)
  ? false
  : `Mac-only: needs the default fence roots under ${MAC_PROJECTS_DIR}`;
const SKIP_NO_RUN_TREE_SCRIPT = fs.existsSync(MAC_RUN_TREE_SCRIPT)
  ? false
  : `Mac-only: needs the installed record tree script at ${MAC_RUN_TREE_SCRIPT}`;

/**
 * Starts the real collector HTTP server (the same startServer the
 * production app uses) with a temp SQLite db, so these tests exercise the
 * actual http-server.js hook wiring rather than a hand-rolled stand-in.
 * `lanePlanner` overrides are threaded through as `config.lanePlanner`,
 * which is exactly how http-server.js builds the lane-planner-api deps
 * object (undefined fields fall back to their real production defaults).
 */
async function withServer(lanePlanner = {}) {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'lane-planner-db-'));
  const db = openDb(join(tmpDir, 'test.db'));
  setMeta(db, 'hourly_backfill_v1', 'seeded'); // skip backfill on startup
  const config = {
    port: 0,
    providers: { claude: { enabled: true } },
    providerPeakWindows: {},
    lanePlanner,
  };
  const server = await startServer({ config, db, getStatus: () => ({}) });
  const { port } = /** @type {any} */ (server.address());
  // config.port was 0 (OS-assigned an ephemeral port); the Host-header
  // allowlist in lane-planner-api.js is built per request from
  // deps.config.port, so it must reflect the port requests actually arrive
  // on. config is the same object reference http-server.js closed over, so
  // mutating it here is visible to every subsequent request.
  config.port = port;
  const base = `http://127.0.0.1:${port}`;

  const call = async (method, pathname, { headers, body } = {}) => {
    const res = await fetch(base + pathname, { method, headers, body });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON, fine */ }
    return { status: res.status, json, text, resHeaders: res.headers };
  };

  // fetch() (undici) always sends the real connection host as the Host
  // header and ignores an attempt to override it, so the Host-allowlist
  // tests below use node:http directly, which does let a caller send an
  // arbitrary Host header while still connecting to this loopback test
  // server (the socket destination and the Host header are independent).
  const rawCall = (method, pathname, { headers, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: pathname, method, headers },
        (res) => {
          let data = '';
          res.on('data', (d) => { data += d; });
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(data); } catch { /* not JSON, fine */ }
            resolve({ status: res.statusCode, json, text: data, resHeaders: res.headers });
          });
        }
      );
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });

  const cleanup = () =>
    new Promise((resolve) => {
      server.close(() => {
        try { db.close(); } catch { /* ignore */ }
        rmSync(tmpDir, { recursive: true, force: true });
        resolve(undefined);
      });
    });

  return { call, rawCall, cleanup, port };
}

/**
 * The literal ORDER_MARKER text the real generator module exports (per its
 * contract): the first line of every generated order, and the line that
 * lets a later write refresh the file instead of skipping it.
 */
const ORDER_MARKER = '<!-- generated by lane planner; edit freely, the marker line is what allows the next write to refresh this file -->';

/**
 * A fake generator matching Lane 1's settled shape, with deterministic
 * output. `renderWorkOrder` is only attached to the returned object when a
 * factory function is supplied: omitting it entirely (the default) is what
 * makes this double as the "older generator, no renderWorkOrder export"
 * case the write route must still handle without error. `orderMarker`,
 * when given, is attached as the fake's own exported `ORDER_MARKER` so a
 * test can prove the write route prefers the generator's exported value
 * over its own fallback constant.
 */
function makeFakeGenerator({ planText, laneSeeds, renderWorkOrder, orderMarker, renderLanesPatch: renderLanesPatchOverride } = {}) {
  const generator = {
    renderNewPlan(layout) {
      return planText != null ? planText : `# ${layout.title}\n\nplan for ${layout.planId}\n`;
    },
    renderLanesPatch:
      typeof renderLanesPatchOverride === 'function'
        ? renderLanesPatchOverride
        : (existingText, layout) => {
            return { text: `${existingText}\npatched for ${layout.planId}\n`, report: { updated: [], appended: [], flaggedMissing: [] } };
          },
    renderLaneSeeds() {
      return laneSeeds || [];
    },
  };
  if (typeof renderWorkOrder === 'function') {
    generator.renderWorkOrder = renderWorkOrder;
  }
  if (typeof orderMarker === 'string') {
    generator.ORDER_MARKER = orderMarker;
  }
  return generator;
}

/**
 * A fake spawn that records every call and, after a microtask tick, emits
 * fake stdout/stderr and a close event with `exitCode`. Never touches a
 * real process, so it works whether or not `bash` is on PATH and proves
 * the caller passed an argv array rather than a single shell string.
 */
function makeFakeSpawn({ exitCode = 0, stdout = '', stderr = '' } = {}) {
  const calls = [];
  const fn = (cmd, args) => {
    calls.push({ cmd, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      child.emit('close', exitCode);
    });
    return child;
  };
  fn.calls = calls;
  return fn;
}

function tmpFenceRoot(prefix = 'lane-planner-fence-') {
  return mkdtempSync(join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------------------
// The fence rule
// ---------------------------------------------------------------------------

test('fence: a path outside every allowed root returns 400', async () => {
  const fenceRoot = tmpFenceRoot();
  const outside = tmpFenceRoot('lane-planner-outside-');
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/plans?dir=${encodeURIComponent(outside)}`);
    assert.strictEqual(res.status, 400);
    assert.ok(res.json && res.json.error, 'error body present');
  } finally {
    await cleanup();
    rmSync(outside, { recursive: true, force: true });
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('fence: a literal .. segment is rejected even though it would resolve inside the fence', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    fs.mkdirSync(join(fenceRoot, 'sub'));
    // path.join() would normalize the ".." away before it ever reached the
    // server, defeating this test, so the literal ".." segment is built
    // with string concatenation instead.
    const sneaky = `${fenceRoot}/sub/../PLAN-x.md`;
    const res = await call('GET', `/api/lane-planner/plan?path=${encodeURIComponent(sneaky)}`);
    assert.strictEqual(res.status, 400);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('fence: a symlink inside the fence that resolves outside it is rejected', async () => {
  const fenceRoot = tmpFenceRoot();
  const outside = tmpFenceRoot('lane-planner-outside-');
  fs.symlinkSync(outside, join(fenceRoot, 'evil-link'));
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const target = join(fenceRoot, 'evil-link', 'PLAN-x.md');
    const res = await call('GET', `/api/lane-planner/plan?path=${encodeURIComponent(target)}`);
    assert.strictEqual(res.status, 400);
  } finally {
    await cleanup();
    rmSync(outside, { recursive: true, force: true });
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('fence: deny list excludes a matching top-level folder even though it matches a * root, and /targets omits it', async () => {
  const base = tmpFenceRoot('lane-planner-projects-');
  const allowedDocs = join(base, 'allowed-project', 'docs');
  const deniedDocs = join(base, 'blocked-project', 'docs');
  fs.mkdirSync(allowedDocs, { recursive: true });
  fs.mkdirSync(deniedDocs, { recursive: true });
  const fence = { roots: [join(base, '*', 'docs')], deny: ['blocked-project'] };
  const { call, cleanup } = await withServer({ fence });
  try {
    const targets = await call('GET', '/api/lane-planner/targets');
    assert.strictEqual(targets.status, 200);
    const dirs = targets.json.dirs;
    assert.ok(dirs.some((d) => d.endsWith(join('allowed-project', 'docs'))), 'allowed dir is listed');
    assert.ok(!dirs.some((d) => d.includes('blocked-project')), 'denied dir is excluded from /targets');

    const plansRes = await call('GET', `/api/lane-planner/plans?dir=${encodeURIComponent(deniedDocs)}`);
    assert.strictEqual(plansRes.status, 400, 'denied dir is rejected even though it matches the * root');
  } finally {
    await cleanup();
    rmSync(base, { recursive: true, force: true });
  }
});

test('fence: a deny entry matches regardless of the requested path\'s case (APFS is case-insensitive)', async () => {
  const base = tmpFenceRoot('lane-planner-denycase-');
  // Only the correctly-cased folder actually exists on disk.
  const deniedDocs = join(base, 'DenyMe', 'docs');
  fs.mkdirSync(deniedDocs, { recursive: true });
  const fence = { roots: [join(base, '*', 'docs')], deny: ['DenyMe'] };
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Case Bypass\n\nbody\n' });
  const { call, cleanup } = await withServer({ fence, loadGenerator });
  try {
    // On a case-insensitive filesystem, this path resolves to the same
    // on-disk directory as deniedDocs even though it never appears in that
    // casing on disk. Before the fix, fs.realpathSync (non-native) left the
    // requested casing untouched and the deny check compared it verbatim
    // against "DenyMe", so this variant slipped past the fence.
    const variantDocs = join(base, 'denyme', 'docs');

    const targets = await call('GET', '/api/lane-planner/targets');
    assert.strictEqual(targets.status, 200);
    assert.ok(!targets.json.dirs.some((d) => d.toLowerCase().includes('denyme')), 'denied dir is excluded from /targets');

    const plansRes = await call('GET', `/api/lane-planner/plans?dir=${encodeURIComponent(variantDocs)}`);
    assert.strictEqual(plansRes.status, 400, 'plans route rejects the differently-cased denied dir');

    const planRes = await call('GET', `/api/lane-planner/plan?path=${encodeURIComponent(join(variantDocs, 'PLAN-x.md'))}`);
    assert.strictEqual(planRes.status, 400, 'plan route rejects a path under the differently-cased denied dir');

    const layout = {
      schemaVersion: 1, mode: 'new', title: 'Case Bypass', planId: 'case-bypass',
      targetDocsDir: variantDocs, lanes: [],
    };
    const previewRes = await call('POST', '/api/lane-planner/preview', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout }),
    });
    assert.strictEqual(previewRes.status, 400, 'preview rejects a targetDocsDir differing from a deny entry only by case');
  } finally {
    await cleanup();
    rmSync(base, { recursive: true, force: true });
  }
});

test('config: a fence with only "deny" set still uses the default roots and still denies OptimuMedicine (merge, not replace)', { skip: SKIP_NO_MAC_PROJECTS }, async () => {
  // No roots override at all: a naive `d.fence || DEFAULT_FENCE` would drop
  // the default roots entirely the moment any fence field is supplied,
  // leaving /targets with nothing to enumerate.
  const { call, cleanup } = await withServer({ fence: { deny: ['Extra'] } });
  try {
    const res = await call('GET', '/api/lane-planner/targets');
    assert.strictEqual(res.status, 200);
    assert.ok(res.json.dirs.length > 0, 'the default roots are still enumerated when only deny is overridden');
    assert.ok(
      !res.json.dirs.some((d) => /optimumedicine/i.test(d)),
      'the default OptimuMedicine deny entry still applies even though the config only added "Extra"'
    );
  } finally {
    await cleanup();
  }
});

test('config: a fence with only "roots" set still applies the default deny list (merge, not replace)', async () => {
  const base = tmpFenceRoot('lane-planner-mergeroots-');
  const allowedDocs = join(base, 'allowed-project', 'docs');
  const deniedDocs = join(base, 'OptimuMedicine', 'docs');
  fs.mkdirSync(allowedDocs, { recursive: true });
  fs.mkdirSync(deniedDocs, { recursive: true });
  // No deny key at all: a naive `d.fence || DEFAULT_FENCE` would drop the
  // confidential DEFAULT_DENY entries entirely the moment roots is set.
  const fence = { roots: [join(base, '*', 'docs')] };
  const { call, cleanup } = await withServer({ fence });
  try {
    const targets = await call('GET', '/api/lane-planner/targets');
    assert.strictEqual(targets.status, 200);
    assert.ok(targets.json.dirs.some((d) => d.endsWith(join('allowed-project', 'docs'))), 'allowed dir is listed');
    assert.ok(
      !targets.json.dirs.some((d) => /optimumedicine/i.test(d)),
      'the default deny list still applies when only roots was overridden'
    );

    const plansRes = await call('GET', `/api/lane-planner/plans?dir=${encodeURIComponent(deniedDocs)}`);
    assert.strictEqual(plansRes.status, 400, 'the default-denied OptimuMedicine-cased folder is rejected under the custom star root');
  } finally {
    await cleanup();
    rmSync(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The cross-site request guard (every mutating route)
// ---------------------------------------------------------------------------

test('guard: missing Content-Type: application/json is rejected with 403', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('POST', '/api/lane-planner/preview', {
      headers: { 'X-Lane-Planner': '1' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 403);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('guard: missing X-Lane-Planner header is rejected with 403', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('POST', '/api/lane-planner/preview', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 403);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('guard: an Origin header whose host does not match the Host header is rejected with 403', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('POST', '/api/lane-planner/preview', {
      headers: { ...MUT_HEADERS, Origin: 'http://evil.example:9999' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 403);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('guard: Sec-Fetch-Site: cross-site is rejected with 403', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('POST', '/api/lane-planner/preview', {
      headers: { ...MUT_HEADERS, 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 403);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('guard: no Access-Control-* header is ever sent (no CORS support)', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('PUT', '/api/lane-planner/layouts/cors-check', {
      headers: { ...MUT_HEADERS, Origin: 'http://evil.example:9999' },
      body: JSON.stringify({ title: 'x' }),
    });
    // This request is rejected by the guard (mismatched origin), but the
    // point of this test is independent of that: no response from this
    // module, success or failure, ever carries a CORS header, which is what
    // makes the custom-header requirement above actually effective against
    // a cross-origin browser request (no preflight would ever succeed).
    for (const [name] of res.resHeaders.entries()) {
      assert.ok(!name.toLowerCase().startsWith('access-control-'), `unexpected CORS header: ${name}`);
    }
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('guard: a request with the required headers and no cross-origin signal passes through', async () => {
  const fenceRoot = tmpFenceRoot();
  const layoutsPath = join(fenceRoot, 'lane-layouts.json'); // never the live data/ folder
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, layoutsPath });
  try {
    const res = await call('PUT', '/api/lane-planner/layouts/guard-ok', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ schemaVersion: 1, title: 'x' }),
    });
    assert.strictEqual(res.status, 200, 'a well-formed same-origin request is not blocked by the guard');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The Host allowlist (defeats DNS rebinding, which the Origin-equals-Host
// rule alone does not catch)
// ---------------------------------------------------------------------------

test('guard: a Host header of 127.0.0.1:<the test server\'s real port> passes the allowlist', async () => {
  const fenceRoot = tmpFenceRoot();
  const layoutsPath = join(fenceRoot, 'lane-layouts.json');
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, layoutsPath });
  try {
    // fetch() always sends the real connection host (127.0.0.1:<port>) as
    // the Host header, which is exactly the case under test here.
    const res = await call('PUT', '/api/lane-planner/layouts/host-loopback-ok', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ schemaVersion: 1, title: 'x' }),
    });
    assert.strictEqual(res.status, 200);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('guard: a Host header outside the allowlist is rejected with 403 even when Origin matches Host (DNS rebinding)', async () => {
  const fenceRoot = tmpFenceRoot();
  const { rawCall, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    // An attacker's page, loaded from evil.example, rebinds DNS so a
    // same-origin fetch's Host header names this server. Origin equals Host
    // here, so the old Origin-equals-Host rule alone would let this through;
    // the Host allowlist is the control that actually stops it.
    const res = await rawCall('POST', '/api/lane-planner/preview', {
      headers: { ...MUT_HEADERS, Host: 'evil.example:8990', Origin: 'http://evil.example:8990' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 403);
    assert.deepStrictEqual(res.json, { error: 'host not allowed' });
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('guard: the built-in Tailscale Host passes the allowlist (the phone path, proxy forwards the original Host)', async () => {
  const fenceRoot = tmpFenceRoot();
  const layoutsPath = join(fenceRoot, 'lane-layouts.json');
  const { rawCall, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, layoutsPath });
  try {
    const res = await rawCall('PUT', '/api/lane-planner/layouts/host-tailscale-ok', {
      // The allowlist carries the Tailscale host bare and with the configured
      // port; the test server listens on an ephemeral port, so the bare form
      // is the one that is stable here (the live phone path sends :8990 and
      // config.port is 8990 in production).
      headers: { ...MUT_HEADERS, Host: 'anthonys-macbook-pro.tailb0b3c2.ts.net' },
      body: JSON.stringify({ schemaVersion: 1, title: 'x' }),
    });
    assert.strictEqual(res.status, 200);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The read guard on every lane-planner GET data route (defeats a
// DNS-rebinding page reading a fenced file through a plain cross-site GET,
// which carries no preflight so the mutation guard's custom-header trick
// does not apply to it).
// ---------------------------------------------------------------------------

test('read guard: GET /api/lane-planner/plan with a Host outside the allowlist returns 403', async () => {
  const fenceRoot = tmpFenceRoot();
  const targetPath = join(fenceRoot, 'PLAN-readguard.md');
  fs.writeFileSync(targetPath, '# Read Guard\n');
  const { rawCall, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await rawCall('GET', `/api/lane-planner/plan?path=${encodeURIComponent(targetPath)}`, {
      headers: { Host: 'evil.example:8990' },
    });
    assert.strictEqual(res.status, 403);
    assert.deepStrictEqual(res.json, { error: 'host not allowed' });
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('read guard: GET /api/lane-planner/targets with Sec-Fetch-Site: cross-site returns 403', async () => {
  const fenceRoot = tmpFenceRoot();
  const { rawCall, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await rawCall('GET', '/api/lane-planner/targets', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.strictEqual(res.status, 403);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('read guard: GET /api/lane-planner/targets with the loopback Host still returns 200', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', '/api/lane-planner/targets');
    assert.strictEqual(res.status, 200);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Body cap and JSON parsing
// ---------------------------------------------------------------------------

test('body: a request body over 512 KB is rejected with 413', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const bigValue = 'x'.repeat(600 * 1024);
    const res = await call('PUT', '/api/lane-planner/layouts/too-big', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ padding: bigValue }),
    });
    assert.strictEqual(res.status, 413);
    assert.ok(res.json && res.json.error);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('body: malformed JSON returns 400', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('POST', '/api/lane-planner/preview', {
      headers: MUT_HEADERS,
      body: '{ this is not json',
    });
    assert.strictEqual(res.status, 400);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Generator lazy-load and the 503 when it is missing
// ---------------------------------------------------------------------------

test('generator: preview answers 503 when loadGenerator resolves to null (module missing)', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator: async () => null });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Missing Gen', planId: 'missing-gen', targetDocsDir: fenceRoot, lanes: [] };
    const res = await call('POST', '/api/lane-planner/preview', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout }),
    });
    assert.strictEqual(res.status, 503);
    assert.deepStrictEqual(res.json, { error: 'generator module missing' });
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('generator: write answers 503 when loadGenerator resolves to null (module missing)', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator: async () => null });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Missing Gen', planId: 'missing-gen', targetDocsDir: fenceRoot, lanes: [] };
    const res = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(res.status, 503);
    assert.deepStrictEqual(res.json, { error: 'generator module missing' });
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('generator: with no override, the real dashboard/lane-planner/generator.js loads lazily and preview renders a plan (post-merge)', async () => {
  const fenceRoot = tmpFenceRoot();
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const layout = {
      schemaVersion: 1, mode: 'new', title: 'Real Gen', planId: 'real-gen', targetDocsDir: fenceRoot,
      runner: 'coordinator', coordinator: { modelId: 'fable-5-1' },
      lanes: [
        { id: 'L0', role: 'critic', title: 'Attack this plan', modelId: 'opus-5', effort: 'high', readOnly: true, dependsOn: [] },
        { id: 'L1', role: 'integration', title: 'Integration', modelId: 'fable-5-1', completionReviewer: { modelId: 'opus-5', effort: 'high' }, hygiene: 'gemini-3.8-flash-low', dependsOn: ['L0'] },
      ],
      overrides: [],
    };
    const res = await call('POST', '/api/lane-planner/preview', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout }),
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.exists, false);
    assert.strictEqual(res.json.sha256, null);
    assert.ok(res.json.text.startsWith('# Real Gen\n'));
    assert.ok(res.json.text.includes('### Lane 0: Attack this plan'));
    assert.strictEqual(res.json.targetPath, `${fenceRoot}/PLAN-real-gen.md`);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Preview, the overwrite guard (confirm + sha256), and a clean atomic write
// ---------------------------------------------------------------------------

test('write: a fresh file inside the fence is created, rename leaves no temp file, and preview matches', async () => {
  const fenceRoot = tmpFenceRoot();
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Fresh Plan\n\nbody\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Fresh Plan', planId: 'fresh-plan', targetDocsDir: fenceRoot, lanes: [] };

    const preview = await call('POST', '/api/lane-planner/preview', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout }),
    });
    assert.strictEqual(preview.status, 200);
    assert.strictEqual(preview.json.exists, false);
    assert.strictEqual(preview.json.sha256, null);
    assert.strictEqual(preview.json.diff, null);
    assert.strictEqual(preview.json.text, '# Fresh Plan\n\nbody\n');
    const targetPath = preview.json.targetPath;
    assert.ok(targetPath.endsWith('PLAN-fresh-plan.md'));

    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200);
    assert.strictEqual(write.json.planPath, targetPath);
    assert.ok(write.json.written.includes(targetPath));

    const onDisk = fs.readFileSync(targetPath, 'utf8');
    assert.strictEqual(onDisk, '# Fresh Plan\n\nbody\n');

    const leftovers = fs.readdirSync(fenceRoot).filter((n) => n.includes('.tmp'));
    assert.deepStrictEqual(leftovers, [], 'no temp file left behind after rename');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: an existing file is never overwritten without confirm: true, even with the right sha256', async () => {
  const fenceRoot = tmpFenceRoot();
  const targetPath = join(fenceRoot, 'PLAN-existing-plan.md');
  fs.writeFileSync(targetPath, '# Existing\n\noriginal\n');
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Existing\n\nCHANGED\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Existing', planId: 'existing-plan', targetDocsDir: fenceRoot, lanes: [] };
    const currentSha = sha256(fs.readFileSync(targetPath, 'utf8'));

    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: false, sha256: currentSha }),
    });
    assert.strictEqual(write.status, 409);
    assert.ok(write.json.preview, 'a fresh preview is returned on 409');

    const onDisk = fs.readFileSync(targetPath, 'utf8');
    assert.strictEqual(onDisk, '# Existing\n\noriginal\n', 'file untouched without confirm: true');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: a sha256 mismatch is rejected with 409 and a fresh preview, even with confirm: true', async () => {
  const fenceRoot = tmpFenceRoot();
  const targetPath = join(fenceRoot, 'PLAN-existing-plan-2.md');
  fs.writeFileSync(targetPath, '# Existing2\n\noriginal\n');
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Existing2\n\nCHANGED\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Existing2', planId: 'existing-plan-2', targetDocsDir: fenceRoot, lanes: [] };

    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true, sha256: 'not-the-real-sha' }),
    });
    assert.strictEqual(write.status, 409);
    assert.ok(write.json.preview);
    assert.strictEqual(write.json.preview.exists, true);

    const onDisk = fs.readFileSync(targetPath, 'utf8');
    assert.strictEqual(onDisk, '# Existing2\n\noriginal\n', 'file untouched on a sha mismatch');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: a matching sha256 with confirm: true overwrites the existing file', async () => {
  const fenceRoot = tmpFenceRoot();
  const targetPath = join(fenceRoot, 'PLAN-existing-plan-3.md');
  fs.writeFileSync(targetPath, '# Existing3\n\noriginal\n');
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Existing3\n\nCHANGED\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Existing3', planId: 'existing-plan-3', targetDocsDir: fenceRoot, lanes: [] };
    const preview = await call('POST', '/api/lane-planner/preview', { headers: MUT_HEADERS, body: JSON.stringify({ layout }) });
    assert.strictEqual(preview.status, 200);
    const realSha = preview.json.sha256;
    assert.ok(realSha);

    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true, sha256: realSha }),
    });
    assert.strictEqual(write.status, 200);
    const onDisk = fs.readFileSync(targetPath, 'utf8');
    assert.strictEqual(onDisk, '# Existing3\n\nCHANGED\n');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('preview: new mode over an already-existing target returns a real diff, not null', async () => {
  const fenceRoot = tmpFenceRoot();
  const targetPath = join(fenceRoot, 'PLAN-existing-plan-4.md');
  fs.writeFileSync(targetPath, '# Existing4\n\noriginal\n');
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Existing4\n\nCHANGED\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Existing4', planId: 'existing-plan-4', targetDocsDir: fenceRoot, lanes: [] };

    const preview = await call('POST', '/api/lane-planner/preview', { headers: MUT_HEADERS, body: JSON.stringify({ layout }) });
    assert.strictEqual(preview.status, 200);
    assert.strictEqual(preview.json.exists, true);
    assert.strictEqual(typeof preview.json.diff, 'string', 'new-mode preview over an existing file has a real diff, not null');
    assert.ok(preview.json.diff.startsWith('--- a/'), 'the diff carries a unified-diff header');
    assert.strictEqual(preview.json.report, null, 'new mode never produces a lane-by-lane report');

    // The 409 fresh preview returned by write follows the same rule.
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: false }),
    });
    assert.strictEqual(write.status, 409);
    assert.strictEqual(typeof write.json.preview.diff, 'string', 'the 409 fresh preview also carries a real diff');
    assert.ok(write.json.preview.diff.startsWith('--- a/'));
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The record tree script: argv-only spawn, never a shell string
// ---------------------------------------------------------------------------

test('spawn: the record tree script is invoked with an argv array, never a shell string', async () => {
  const fenceRoot = tmpFenceRoot();
  const fakeSpawn = makeFakeSpawn({ exitCode: 0, stdout: 'Run tree ready\n' });
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Spawn Test\n\nbody\n' });
  const { call, cleanup } = await withServer({
    fence: { roots: [fenceRoot] },
    loadGenerator,
    spawn: fakeSpawn,
    runTreeScript: '/fake/path/new-run-tree.sh',
  });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Spawn Test', planId: 'spawn-test', targetDocsDir: fenceRoot, lanes: [] };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200);
    assert.strictEqual(write.json.scriptExitCode, 0);
    assert.strictEqual(write.json.scriptOutput, 'Run tree ready\n');
    assert.deepStrictEqual(write.json.scriptWarnings, []);

    assert.strictEqual(fakeSpawn.calls.length, 1);
    const call0 = fakeSpawn.calls[0];
    assert.strictEqual(call0.cmd, 'bash');
    assert.ok(Array.isArray(call0.args), 'second argument is an argv array, not a shell string');
    assert.strictEqual(call0.args[0], '/fake/path/new-run-tree.sh');
    // The docsDir argument is layout.targetDocsDir exactly as given (Lane
    // 1's generator derives paths from this same raw value, so the fence
    // check validates it via realpath but does not replace it).
    assert.strictEqual(call0.args[1], fenceRoot);
    assert.strictEqual(call0.args[2], 'spawn-test');
    assert.strictEqual(call0.args[3], write.json.planPath);
    assert.strictEqual(call0.args.length, 4);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('spawn: stderr lines mentioning "warning" are surfaced separately in scriptWarnings', async () => {
  const fenceRoot = tmpFenceRoot();
  const fakeSpawn = makeFakeSpawn({ exitCode: 0, stderr: 'warning: something odd\nnot a problem line\n' });
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Warn Test\n\nbody\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: fakeSpawn });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Warn Test', planId: 'warn-test', targetDocsDir: fenceRoot, lanes: [] };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200);
    assert.deepStrictEqual(write.json.scriptWarnings, ['warning: something odd']);
    assert.ok(write.json.scriptOutput.includes('warning: something odd'));
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('spawn: a non-function spawn override falls back to the real spawn instead of crashing', async () => {
  const fenceRoot = tmpFenceRoot();
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Nonsense Spawn\n\nbody\n' });
  // 'nonsense' is truthy, so a naive `d.spawn || realSpawn` would use the
  // string itself as the spawn function; calling a string throws, which
  // would surface here as a 500 instead of a clean write.
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: 'nonsense' });
  try {
    const layout = { schemaVersion: 1, mode: 'new', title: 'Nonsense Spawn', planId: 'nonsense-spawn', targetDocsDir: fenceRoot, lanes: [] };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));
    assert.strictEqual(typeof write.json.scriptExitCode, 'number', 'the real spawn ran the real script instead of throwing');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Lane file front-matter reseeding, using the real record-tree script
// ---------------------------------------------------------------------------

test('write: seeds front matter only for lane files the real script just created, and never touches a pre-existing one', { skip: SKIP_NO_RUN_TREE_SCRIPT }, async () => {
  const fenceRoot = tmpFenceRoot();
  const planText = [
    '# Lane Seed Test',
    '',
    '## Lanes',
    '',
    '### Lane 0: Attack this plan',
    '',
    'critique body',
    '',
    '### Lane 1: Do the work',
    '',
    'writer body',
    '',
  ].join('\n');
  // Lane 1's renderLaneSeeds shape: an array of { fileName, frontMatter },
  // frontMatter being the complete "---"-delimited block plus a trailing
  // newline, ready to drop in as-is.
  const laneSeeds = [
    {
      fileName: 'L0.md',
      frontMatter: '---\nlane: L0\ntitle: Attack this plan\nstate: seeded\nmodel: opus-5\nrunner: claude\nworktree: none\nreview: pending\ndepends_on: none\nupdated: 2026-09-05T00:00Z\n---\n',
    },
    {
      fileName: 'L1.md',
      frontMatter: '---\nlane: L1\ntitle: Do the work\nstate: seeded\nmodel: gemini-3.8-flash\nrunner: antigravity\nworktree: /tmp/x\nreview: pending\ndepends_on: none\nupdated: 2026-09-05T00:00Z\n---\n',
    },
  ];
  const loadGenerator = async () => makeFakeGenerator({ planText, laneSeeds });

  // Pre-seed L0's lane file as though a previous run already created it, so
  // the write must leave it completely untouched.
  const preRunTreeDir = join(fenceRoot, 'runs', 'lane-seed-test', 'lanes');
  fs.mkdirSync(preRunTreeDir, { recursive: true });
  const l0Path = join(preRunTreeDir, 'L0.md');
  fs.writeFileSync(l0Path, '---\nlane: L0\ntitle: pre-existing\nstate: planned\n---\n\n# L0: pre-existing\n\nORIGINAL BODY\n');

  // Real spawn + the real, already-installed record tree script: this test
  // proves the seeding logic against the script's actual output, not a
  // simulated one. It writes only under fenceRoot (a temp dir).
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'Lane Seed Test',
      planId: 'lane-seed-test',
      targetDocsDir: fenceRoot,
      lanes: [{ id: 'L0', role: 'critic', title: 'Attack this plan' }, { id: 'L1', role: 'writer', title: 'Do the work' }],
    };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));
    assert.strictEqual(write.json.scriptExitCode, 0, write.json.scriptOutput);

    const l1Path = join(preRunTreeDir, 'L1.md');
    assert.ok(fs.existsSync(l1Path), 'the script created L1.md');
    assert.ok(write.json.written.includes(l1Path), 'the newly seeded L1.md is listed in written');
    assert.ok(!write.json.written.includes(l0Path), 'the pre-existing L0.md is not listed in written');

    const l1Text = fs.readFileSync(l1Path, 'utf8');
    assert.ok(l1Text.startsWith('---\nlane: L1\ntitle: Do the work\nstate: seeded\n'), 'L1 front matter was replaced with the seed');
    assert.ok(l1Text.includes('# L1: Do the work'), 'the script-generated body is preserved');
    assert.ok(l1Text.includes('(helper appends the work order it received)'), 'the script-generated body is preserved byte for byte');

    const l0Text = fs.readFileSync(l0Path, 'utf8');
    assert.strictEqual(l0Text, '---\nlane: L0\ntitle: pre-existing\nstate: planned\n---\n\n# L0: pre-existing\n\nORIGINAL BODY\n', 'pre-existing lane file is untouched');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Work orders at write time (orders/<lane id>.md)
// ---------------------------------------------------------------------------

test('write: a first write creates the order with the marker as its first line, atomically, and listed in written', async () => {
  const fenceRoot = tmpFenceRoot();
  const seenCalls = [];
  const renderWorkOrder = (layout, lane, planPath, runTreePath, options) => {
    seenCalls.push({ laneId: lane.id, planPath, runTreePath, options });
    return `${ORDER_MARKER}\n# Work order: ${layout.title}, ${lane.id}\n\nRead first: ${planPath}\nRun tree: ${runTreePath}\n`;
  };
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Orders Plan\n\nbody\n', renderWorkOrder, orderMarker: ORDER_MARKER });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'Orders Plan',
      planId: 'orders-plan',
      targetDocsDir: fenceRoot,
      lanes: [
        { id: 'L0', role: 'critic', title: 'Attack this plan' },
        { id: 'L1', role: 'writer', title: 'Do the work' },
      ],
    };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));

    const runTreePath = write.json.runTreePath;
    const ordersDir = join(runTreePath, 'orders');
    const l0OrderPath = join(ordersDir, 'L0.md');
    const l1OrderPath = join(ordersDir, 'L1.md');

    assert.ok(fs.existsSync(l0OrderPath), 'orders/L0.md was written');
    assert.ok(fs.existsSync(l1OrderPath), 'orders/L1.md was written');
    assert.ok(write.json.written.includes(l0OrderPath), 'orders/L0.md is listed in written');
    assert.ok(write.json.written.includes(l1OrderPath), 'orders/L1.md is listed in written');
    assert.deepStrictEqual(write.json.ordersSkipped, [], 'nothing was skipped on a first write');
    assert.deepStrictEqual(write.json.writeFailures, [], 'nothing failed on a first write');
    assert.strictEqual(fs.readdirSync(ordersDir).length, 2);

    // Every order lives inside the fenced run tree, not merely somewhere on disk.
    assert.ok(l0OrderPath.startsWith(runTreePath + '/'));
    assert.ok(l1OrderPath.startsWith(runTreePath + '/'));

    const l0Text = fs.readFileSync(l0OrderPath, 'utf8');
    assert.strictEqual(l0Text, `${ORDER_MARKER}\n# Work order: Orders Plan, L0\n\nRead first: ${write.json.planPath}\nRun tree: ${runTreePath}\n`);
    assert.strictEqual(l0Text.split('\n')[0], ORDER_MARKER, 'the marker is the file\'s first line');
    const l1Text = fs.readFileSync(l1OrderPath, 'utf8');
    assert.strictEqual(l1Text, `${ORDER_MARKER}\n# Work order: Orders Plan, L1\n\nRead first: ${write.json.planPath}\nRun tree: ${runTreePath}\n`);

    // renderWorkOrder was called with the plan file path and the run tree
    // path, once per lane, using the lane's own id string as the file name,
    // and undefined existingPlanText (new mode).
    assert.deepStrictEqual(
      seenCalls.map((c) => c.laneId).sort(),
      ['L0', 'L1']
    );
    for (const c of seenCalls) {
      assert.strictEqual(c.planPath, write.json.planPath);
      assert.strictEqual(c.runTreePath, runTreePath);
      assert.strictEqual(c.options.existingPlanText, undefined, 'new mode passes undefined existingPlanText');
    }

    // No leftover .tmp file from the atomic write.
    const leftoverTmp = fs.readdirSync(ordersDir).filter((f) => f.includes('.tmp'));
    assert.deepStrictEqual(leftoverTmp, []);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: a second write over a marker file refreshes its content', async () => {
  const fenceRoot = tmpFenceRoot();
  let callCount = 0;
  const renderWorkOrder = (layout, lane) => {
    callCount += 1;
    return `${ORDER_MARKER}\norder for ${lane.id}, revision ${callCount}\n`;
  };
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Refresh Plan\n\nbody\n', renderWorkOrder, orderMarker: ORDER_MARKER });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'Refresh Plan',
      planId: 'refresh-plan',
      targetDocsDir: fenceRoot,
      lanes: [{ id: 'L0', role: 'writer', title: 'Solo lane' }],
    };
    const write1 = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write1.status, 200, JSON.stringify(write1.json));
    const orderPath = join(write1.json.runTreePath, 'orders', 'L0.md');
    assert.strictEqual(fs.readFileSync(orderPath, 'utf8'), `${ORDER_MARKER}\norder for L0, revision 1\n`);
    assert.ok(write1.json.written.includes(orderPath), 'the new order is listed in written');
    assert.deepStrictEqual(write1.json.ordersSkipped, []);

    const currentPlanText = fs.readFileSync(write1.json.planPath, 'utf8');
    const write2 = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true, sha256: sha256(currentPlanText) }),
    });
    assert.strictEqual(write2.status, 200, JSON.stringify(write2.json));
    assert.strictEqual(
      fs.readFileSync(orderPath, 'utf8'),
      `${ORDER_MARKER}\norder for L0, revision 2\n`,
      'the marker file is refreshed with the latest render on a second write'
    );
    assert.ok(write2.json.written.includes(orderPath), 'the refreshed order is listed in written');
    assert.deepStrictEqual(write2.json.ordersSkipped, [], 'a refreshed marker file is not reported as skipped');
    assert.strictEqual(callCount, 2, 'renderWorkOrder is called again on the second write');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: an order whose first line is not the marker (a hand edit that removed it) is left byte for byte and reported in ordersSkipped', async () => {
  const fenceRoot = tmpFenceRoot();
  let renderCalled = false;
  const renderWorkOrder = () => {
    renderCalled = true;
    return `${ORDER_MARKER}\nshould never be written\n`;
  };
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Hand Edit Plan\n\nbody\n', renderWorkOrder, orderMarker: ORDER_MARKER });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'Hand Edit Plan',
      planId: 'hand-edit-plan',
      targetDocsDir: fenceRoot,
      lanes: [{ id: 'L0', role: 'writer', title: 'Solo lane' }],
    };
    // Simulate a hand-edited order that already exists before any write:
    // its first line is not the marker, meaning someone removed the marker
    // to protect their edit.
    const runTreePath = `${fenceRoot}/runs/hand-edit-plan`;
    const ordersDir = join(runTreePath, 'orders');
    fs.mkdirSync(ordersDir, { recursive: true });
    const orderPath = join(ordersDir, 'L0.md');
    const handEditedText = '# Hand-edited order\n\nkeep this exactly as is\n';
    fs.writeFileSync(orderPath, handEditedText);

    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));
    assert.strictEqual(fs.readFileSync(orderPath, 'utf8'), handEditedText, 'the hand-edited order is left byte for byte');
    assert.ok(!write.json.written.includes(orderPath), 'the skipped order is not listed in written');
    assert.deepStrictEqual(write.json.ordersSkipped, [orderPath], 'the untouched order is reported in ordersSkipped');
    assert.strictEqual(renderCalled, false, 'renderWorkOrder is never called for an order that will be skipped');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: renderWorkOrder receives existingPlanText as the plan\'s previous content in update mode, and undefined in new mode', async () => {
  const fenceRoot = tmpFenceRoot();
  const seenCalls = [];
  const renderWorkOrder = (layout, lane, planPath, runTreePath, options) => {
    seenCalls.push({ mode: layout.mode, laneId: lane.id, existingPlanText: options && options.existingPlanText });
    return `${ORDER_MARKER}\norder for ${lane.id} in ${layout.mode} mode\n`;
  };

  // New mode: undefined, even though the target already exists on disk
  // (new mode has no "previous" plan text of its own to hand along).
  const newFenceRoot = tmpFenceRoot();
  const newTargetPath = join(newFenceRoot, 'PLAN-new-mode-order.md');
  fs.writeFileSync(newTargetPath, '# New Mode Order\n\noriginal\n');
  const loadGeneratorNew = async () => makeFakeGenerator({ planText: '# New Mode Order\n\nCHANGED\n', renderWorkOrder, orderMarker: ORDER_MARKER });
  const serverNew = await withServer({ fence: { roots: [newFenceRoot] }, loadGenerator: loadGeneratorNew, spawn: makeFakeSpawn() });
  try {
    const layoutNew = {
      schemaVersion: 1, mode: 'new', title: 'New Mode Order', planId: 'new-mode-order',
      targetDocsDir: newFenceRoot, lanes: [{ id: 'L0', role: 'writer', title: 'Solo lane' }],
    };
    const previewNew = await serverNew.call('POST', '/api/lane-planner/preview', { headers: MUT_HEADERS, body: JSON.stringify({ layout: layoutNew }) });
    const writeNew = await serverNew.call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout: layoutNew, confirm: true, sha256: previewNew.json.sha256 }),
    });
    assert.strictEqual(writeNew.status, 200, JSON.stringify(writeNew.json));
  } finally {
    await serverNew.cleanup();
    rmSync(newFenceRoot, { recursive: true, force: true });
  }

  // Update mode: renderWorkOrder must see the text just written (post-patch),
  // not the plan file's pre-write content - otherwise an order's Lane block
  // could name a stale model/runtime while its envelope (built fresh from
  // `layout`) names the new one. The fake renderLanesPatch below swaps the
  // MODEL/RUNTIME markers to the new lane's values but leaves everything
  // else, including the hand-written work order prose, untouched - the same
  // shape the real generator's patch keeps: canonical fields updated in
  // place, hand-written prose left alone.
  const updateFenceRoot = tmpFenceRoot();
  const existingPlanPath = join(updateFenceRoot, 'PLAN-update-mode-order.md');
  const previousPlanText = [
    '# Update Mode Order',
    '',
    '### Lane L0: Solo lane',
    'MODEL: old-model-id',
    'RUNTIME: old-runtime',
    '',
    'Hand-written work order prose: talk to the on-call before touching prod.',
    '',
  ].join('\n');
  fs.writeFileSync(existingPlanPath, previousPlanText);
  const renderLanesPatch = (existingText, layout) => {
    const newModelId = layout.lanes[0].modelId;
    const text = existingText
      .replace('MODEL: old-model-id', `MODEL: ${newModelId}`)
      .replace('RUNTIME: old-runtime', 'RUNTIME: new-runtime');
    return { text, report: { updated: ['L0'], appended: [], flaggedMissing: [] } };
  };
  const loadGeneratorUpdate = async () => makeFakeGenerator({ renderWorkOrder, orderMarker: ORDER_MARKER, renderLanesPatch });
  const serverUpdate = await withServer({ fence: { roots: [updateFenceRoot] }, loadGenerator: loadGeneratorUpdate, spawn: makeFakeSpawn() });
  let finalTextOnDisk;
  try {
    const layoutUpdate = {
      schemaVersion: 1, mode: 'update', title: 'Update Mode Order', planId: 'update-mode-order',
      targetDocsDir: updateFenceRoot, existingPlanPath,
      lanes: [{ id: 'L0', role: 'writer', title: 'Solo lane', modelId: 'new-model-id' }],
    };
    const writeUpdate = await serverUpdate.call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout: layoutUpdate, confirm: true, sha256: sha256(previousPlanText) }),
    });
    assert.strictEqual(writeUpdate.status, 200, JSON.stringify(writeUpdate.json));
    finalTextOnDisk = fs.readFileSync(existingPlanPath, 'utf8');
  } finally {
    await serverUpdate.cleanup();
    rmSync(updateFenceRoot, { recursive: true, force: true });
  }

  const newCall = seenCalls.find((c) => c.mode === 'new');
  const updateCall = seenCalls.find((c) => c.mode === 'update');
  assert.ok(newCall, 'renderWorkOrder was called for the new-mode write');
  assert.ok(updateCall, 'renderWorkOrder was called for the update-mode write');
  assert.strictEqual(newCall.existingPlanText, undefined, 'new mode passes undefined existingPlanText');

  assert.strictEqual(
    updateCall.existingPlanText,
    finalTextOnDisk,
    'update mode passes the text actually written to disk (post-patch), not the plan\'s pre-write content'
  );
  assert.notStrictEqual(
    updateCall.existingPlanText,
    previousPlanText,
    'the post-patch text is not the same as the stale pre-write text once a lane\'s model changed'
  );
  assert.ok(
    updateCall.existingPlanText.includes('MODEL: new-model-id'),
    'the order reflects the post-patch block, naming the new model rather than the old one'
  );
  assert.ok(
    !updateCall.existingPlanText.includes('MODEL: old-model-id'),
    'the stale, pre-patch model name is gone from what renderWorkOrder sees'
  );
  assert.ok(
    updateCall.existingPlanText.includes('Hand-written work order prose: talk to the on-call before touching prod.'),
    'the hand-written work order prose survives the patch and is still available to be reproduced verbatim'
  );
});

test('write: a generator without renderWorkOrder still writes the plan, with no orders directory and no error', async () => {
  const fenceRoot = tmpFenceRoot();
  // makeFakeGenerator with no renderWorkOrder factory omits the export
  // entirely, matching an older generator module built before Lane 2 adds
  // it (or one that never adds it).
  const loadGenerator = async () => makeFakeGenerator({ planText: '# No Orders Plan\n\nbody\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'No Orders Plan',
      planId: 'no-orders-plan',
      targetDocsDir: fenceRoot,
      lanes: [{ id: 'L0', role: 'writer', title: 'Solo lane' }],
    };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));
    assert.ok(fs.existsSync(write.json.planPath), 'the plan file was still written');
    const ordersDir = join(write.json.runTreePath, 'orders');
    assert.ok(!fs.existsSync(ordersDir), 'no orders directory was created when renderWorkOrder is absent');
    assert.ok(
      !write.json.written.some((p) => p.includes(`${join('orders', 'L0.md')}`)),
      'no order path is listed in written'
    );
    assert.deepStrictEqual(write.json.ordersSkipped, []);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: orders are skipped entirely, with a scriptWarnings line, when the record tree script exits non-zero', async () => {
  const fenceRoot = tmpFenceRoot();
  let renderCalled = false;
  const renderWorkOrder = () => {
    renderCalled = true;
    return 'should never be written\n';
  };
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Failing Script Plan\n\nbody\n', renderWorkOrder });
  const fakeSpawn = makeFakeSpawn({ exitCode: 1, stderr: 'record tree script blew up\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: fakeSpawn });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'Failing Script Plan',
      planId: 'failing-script-plan',
      targetDocsDir: fenceRoot,
      lanes: [{ id: 'L0', role: 'writer', title: 'Solo lane' }],
    };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));
    assert.strictEqual(write.json.scriptExitCode, 1);
    assert.ok(fs.existsSync(write.json.planPath), 'the plan file itself is still written even though the script failed');

    const ordersDir = join(write.json.runTreePath, 'orders');
    assert.ok(!fs.existsSync(ordersDir), 'no orders directory was created when the script exits non-zero');
    assert.strictEqual(renderCalled, false, 'renderWorkOrder is never even called when the script exits non-zero');
    assert.ok(
      write.json.scriptWarnings.some((w) => /orders skipped/.test(w) && /non-zero/.test(w)),
      'a scriptWarnings line explains the orders were skipped'
    );
    assert.deepStrictEqual(write.json.ordersSkipped, []);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('write: a best-effort write that fails (overrides note blocked by a file at decisions/) still answers 200 and is listed in writeFailures', async () => {
  const fenceRoot = tmpFenceRoot();
  const planId = 'blocked-overrides-plan';
  // A regular file where the run tree's decisions/ directory should go, so
  // creating the overrides note inside it fails. This works even as root,
  // where a read-only chmod would not block the write.
  const runTreeDir = join(fenceRoot, 'runs', planId);
  fs.mkdirSync(runTreeDir, { recursive: true });
  const blocker = join(runTreeDir, 'decisions');
  fs.writeFileSync(blocker, 'not a directory\n');
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Blocked Overrides Plan\n\nbody\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'Blocked Overrides Plan',
      planId,
      targetDocsDir: fenceRoot,
      lanes: [{ id: 'L0', role: 'writer', title: 'Solo lane' }],
      overrides: [{ slotId: 'L0', code: 'secret-override-code', message: 'kept on purpose', keptAt: 'now' }],
    };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));
    assert.ok(fs.existsSync(write.json.planPath), 'the plan file itself still landed');
    assert.deepStrictEqual(write.json.written, [write.json.planPath], 'the failed overrides note is not listed in written');
    assert.deepStrictEqual(write.json.ordersSkipped, []);

    assert.ok(Array.isArray(write.json.writeFailures), 'writeFailures is an array');
    assert.strictEqual(write.json.writeFailures.length, 1, JSON.stringify(write.json.writeFailures));
    const [failure] = write.json.writeFailures;
    assert.deepStrictEqual(Object.keys(failure).sort(), ['error', 'path']);
    assert.ok(failure.path.startsWith(blocker + '/'), `failure path is inside decisions/: ${failure.path}`);
    assert.ok(failure.path.endsWith('-planner-overrides.md'), failure.path);
    assert.match(failure.error, /^E[A-Z]+$/, 'error is the fs error code only');
    assert.ok(!JSON.stringify(write.json).includes('secret-override-code'), 'no overrides note content leaks into the response');

    assert.strictEqual(fs.readFileSync(blocker, 'utf8'), 'not a directory\n', 'the file in the way is left untouched');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Lane id validation (orders/<lane id>.md path-traversal hardening)
// ---------------------------------------------------------------------------

test('validation: a lane id that is not ^L[0-9]+$ is rejected with 400 for both write and preview, before the script ever runs and with nothing written', async () => {
  const fenceRoot = tmpFenceRoot();
  const fakeSpawn = makeFakeSpawn();
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Should Never Render\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: fakeSpawn });
  try {
    const badLaneIdCases = [
      [{ id: '../../escape', role: 'writer', title: 'x' }],
      [{ id: 'L1/x', role: 'writer', title: 'x' }],
      [{ id: null, role: 'writer', title: 'x' }],
      [{ role: 'writer', title: 'x' }], // id entirely absent
      [{ id: 'not-a-lane-id', role: 'writer', title: 'x' }],
    ];
    let n = 0;
    for (const lanes of badLaneIdCases) {
      n += 1;
      const layout = {
        schemaVersion: 1, mode: 'new', title: 'Bad Lane Id', planId: `bad-lane-id-${n}`, targetDocsDir: fenceRoot, lanes,
      };

      const writeRes = await call('POST', '/api/lane-planner/write', {
        headers: MUT_HEADERS,
        body: JSON.stringify({ layout, confirm: true }),
      });
      assert.strictEqual(writeRes.status, 400, `write rejects lanes ${JSON.stringify(lanes)}`);
      assert.deepStrictEqual(writeRes.json, { error: 'lane ids must match ^L[0-9]+$' });

      const previewRes = await call('POST', '/api/lane-planner/preview', {
        headers: MUT_HEADERS,
        body: JSON.stringify({ layout }),
      });
      assert.strictEqual(previewRes.status, 400, `preview rejects lanes ${JSON.stringify(lanes)}`);
      assert.deepStrictEqual(previewRes.json, { error: 'lane ids must match ^L[0-9]+$' });
    }

    assert.strictEqual(fakeSpawn.calls.length, 0, 'the record tree script was never spawned for an invalid lane id');
    assert.ok(!fs.existsSync(join(fenceRoot, 'runs')), 'no run tree directory was ever created under the fence root');
    assert.ok(!fs.existsSync(join(fenceRoot, 'PLAN-bad-lane-id-1.md')), 'no plan file was ever written for an invalid lane id');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('validation: a valid lane id (^L[0-9]+$) still writes normally', async () => {
  const fenceRoot = tmpFenceRoot();
  const renderWorkOrder = (layout, lane) => `order for ${lane.id}\n`;
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Valid Lane Id Plan\n\nbody\n', renderWorkOrder });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: makeFakeSpawn() });
  try {
    const layout = {
      schemaVersion: 1,
      mode: 'new',
      title: 'Valid Lane Id Plan',
      planId: 'valid-lane-id-plan',
      targetDocsDir: fenceRoot,
      lanes: [{ id: 'L3', role: 'writer', title: 'Solo lane' }],
    };
    const write = await call('POST', '/api/lane-planner/write', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ layout, confirm: true }),
    });
    assert.strictEqual(write.status, 200, JSON.stringify(write.json));
    const orderPath = join(write.json.runTreePath, 'orders', 'L3.md');
    assert.strictEqual(fs.readFileSync(orderPath, 'utf8'), 'order for L3\n');
    assert.ok(write.json.written.includes(orderPath));
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// layout.planId validation
// ---------------------------------------------------------------------------

test('validation: an invalid planId is rejected with 400 for both write and preview, before the script ever runs', async () => {
  const fenceRoot = tmpFenceRoot();
  const fakeSpawn = makeFakeSpawn();
  const loadGenerator = async () => makeFakeGenerator({ planText: '# Should Never Render\n' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator, spawn: fakeSpawn });
  try {
    const badPlanIds = ['../escape', 'ab', 'Has Caps'];
    for (const planId of badPlanIds) {
      const layout = { schemaVersion: 1, mode: 'new', title: 'Bad Plan Id', planId, targetDocsDir: fenceRoot, lanes: [] };

      const writeRes = await call('POST', '/api/lane-planner/write', {
        headers: MUT_HEADERS,
        body: JSON.stringify({ layout, confirm: true }),
      });
      assert.strictEqual(writeRes.status, 400, `write rejects planId ${JSON.stringify(planId)}`);
      assert.match(writeRes.json.error, /planId/);

      const previewRes = await call('POST', '/api/lane-planner/preview', {
        headers: MUT_HEADERS,
        body: JSON.stringify({ layout }),
      });
      assert.strictEqual(previewRes.status, 400, `preview rejects planId ${JSON.stringify(planId)}`);
      assert.match(previewRes.json.error, /planId/);
    }

    // deriveRunTreePath (and everything downstream of it: mkdir, the spawn
    // call) is only ever reached after layout validation passes, so an
    // invalid planId must never trigger a spawn or create a run tree
    // directory under the fence root.
    assert.strictEqual(fakeSpawn.calls.length, 0, 'the record tree script was never spawned for an invalid planId');
    assert.ok(!fs.existsSync(join(fenceRoot, 'runs')), 'no run tree directory was ever created under the fence root');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Layouts: round trip through PUT, GET, DELETE
// ---------------------------------------------------------------------------

test('layouts: round trip through PUT, GET, and DELETE', async () => {
  const fenceRoot = tmpFenceRoot();
  const layoutsPath = join(fenceRoot, 'data', 'lane-layouts.json'); // directory does not exist yet
  const { call, cleanup } = await withServer({ layoutsPath });
  try {
    const layout = { schemaVersion: 1, title: 'Saved', mode: 'new', planId: 'saved-layout', targetDocsDir: fenceRoot, lanes: [] };

    const putRes = await call('PUT', '/api/lane-planner/layouts/my-layout', {
      headers: MUT_HEADERS,
      body: JSON.stringify(layout),
    });
    assert.strictEqual(putRes.status, 200);
    assert.strictEqual(putRes.json.name, 'my-layout');
    assert.ok(putRes.json.savedAt);
    assert.ok(fs.existsSync(layoutsPath), 'the layouts store file (and its directory) was created on first save');

    const listRes = await call('GET', '/api/lane-planner/layouts');
    assert.strictEqual(listRes.status, 200);
    assert.deepStrictEqual(listRes.json.layouts.map((l) => l.name), ['my-layout']);

    const getRes = await call('GET', '/api/lane-planner/layouts/my-layout');
    assert.strictEqual(getRes.status, 200);
    assert.deepStrictEqual(getRes.json, layout);

    const delRes = await call('DELETE', '/api/lane-planner/layouts/my-layout', { headers: MUT_HEADERS });
    assert.strictEqual(delRes.status, 200);
    assert.deepStrictEqual(delRes.json, { deleted: true, name: 'my-layout' });

    const getAfterDelete = await call('GET', '/api/lane-planner/layouts/my-layout');
    assert.strictEqual(getAfterDelete.status, 404);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('layouts: an invalid name is rejected with 400', async () => {
  const fenceRoot = tmpFenceRoot();
  const layoutsPath = join(fenceRoot, 'lane-layouts.json');
  const { call, cleanup } = await withServer({ layoutsPath });
  try {
    const res = await call('PUT', '/api/lane-planner/layouts/Not_Valid!', {
      headers: MUT_HEADERS,
      body: JSON.stringify({ title: 'x' }),
    });
    assert.strictEqual(res.status, 400);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('layouts: a malformed percent-escape in the name returns 400 JSON instead of a 500', async () => {
  const fenceRoot = tmpFenceRoot();
  const layoutsPath = join(fenceRoot, 'lane-layouts.json');
  const { rawCall, cleanup } = await withServer({ layoutsPath });
  try {
    // A lone "%" (or any escape not followed by two valid hex digits) makes
    // decodeURIComponent throw a URIError; before the fix that propagated
    // as an unhandled rejection and surfaced as a 500.
    const res = await rawCall('GET', '/api/lane-planner/layouts/%', {});
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(res.json, { error: 'invalid layout name' });
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Unknown routes and the existing API surface
// ---------------------------------------------------------------------------

test('routing: an unknown /api/lane-planner path returns 404 JSON', async () => {
  const { call, cleanup } = await withServer();
  try {
    const res = await call('GET', '/api/lane-planner/does-not-exist');
    assert.strictEqual(res.status, 404);
    assert.ok(res.json && res.json.error);
  } finally {
    await cleanup();
  }
});

test('routing: the existing /api/status route is unaffected by the new hook', async () => {
  const { call, cleanup } = await withServer();
  try {
    const res = await call('GET', '/api/status');
    assert.strictEqual(res.status, 200);
  } finally {
    await cleanup();
  }
});

test('routing: the existing /api/ 404 fallback still behaves the same for an unrelated unknown path', async () => {
  const { call, cleanup } = await withServer();
  try {
    const res = await call('GET', '/api/totally-unrelated');
    assert.strictEqual(res.status, 404);
    assert.ok(res.json && res.json.error);
  } finally {
    await cleanup();
  }
});

test('routing: GET /lane-planner and /lane-planner/ both serve the page as text/html (post-merge)', async () => {
  const { call, cleanup } = await withServer();
  try {
    const res1 = await call('GET', '/lane-planner');
    assert.strictEqual(res1.status, 200);
    assert.ok(String(res1.resHeaders.get('content-type') || '').startsWith('text/html'));
    assert.ok(res1.text.includes('/lane-planner/app.js'));
    const res2 = await call('GET', '/lane-planner/');
    assert.strictEqual(res2.status, 200);
  } finally {
    await cleanup();
  }
});

// ---------------------------------------------------------------------------
// GET /api/lane-planner/run route
// ---------------------------------------------------------------------------

test('run route: missing path query parameter returns 400', async () => {
  const { call, cleanup } = await withServer();
  try {
    const res = await call('GET', '/api/lane-planner/run');
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.json.error, 'path is required');
  } finally {
    await cleanup();
  }
});

test('run route: path outside allowed fence returns 400', async () => {
  const fenceRoot = tmpFenceRoot();
  const outsideRoot = tmpFenceRoot('lane-planner-outside-');
  const outsideRun = join(outsideRoot, 'runs', 'plan-1');
  fs.mkdirSync(outsideRun, { recursive: true });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(outsideRun)}`);
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.json.error, 'path is outside the allowed fence');
  } finally {
    await cleanup();
    rmSync(outsideRoot, { recursive: true, force: true });
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: path not ending in a runs/<id> folder returns 400', async () => {
  const fenceRoot = tmpFenceRoot();
  const notRunDir = join(fenceRoot, 'docs', 'not-a-run');
  fs.mkdirSync(notRunDir, { recursive: true });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(notRunDir)}`);
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.json.error, 'path must end in a runs/<id> folder');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: read guard blocks cross-site request with 403', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'test-run');
  fs.mkdirSync(join(runDir, 'lanes'), { recursive: true });
  const { rawCall, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await rawCall('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.strictEqual(res.status, 403);
    assert.ok(res.json && res.json.error);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: missing lanes/ folder returns 404 JSON', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'empty-run');
  fs.mkdirSync(runDir, { recursive: true });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 404);
    assert.deepStrictEqual(res.json, { error: 'run tree has no lanes directory' });
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: valid run tree parses lanes, logs, board, and derived planPath', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', '2026-09-06-sample-run');
  const lanesDir = join(runDir, 'lanes');
  const logsDir = join(runDir, 'logs');
  fs.mkdirSync(lanesDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });

  fs.writeFileSync(
    join(runDir, 'INDEX.md'),
    // The real bulleted form the coordinator republishes, note and all
    // (see /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md).
    '# Run Index\n\n- Lane board: https://claude.ai/code/artifact/sample-board-id (source: board/lane-board.html, regenerated at each lane event)\n',
    'utf8'
  );

  fs.writeFileSync(
    join(lanesDir, 'L1.md'),
    [
      '---',
      'lane: L1',
      'title: "Writer lane"',
      'state: running',
      'model: gemini-3.8-flash',
      'runner: coordinator',
      'worktree: /some/worktree/L1',
      'review: pending',
      'depends_on: none',
      'updated: 2026-09-06T05:00:00Z',
      '---',
      '',
      '# Body of L1',
    ].join('\n'),
    'utf8'
  );

  fs.writeFileSync(
    join(lanesDir, 'L2.md'),
    [
      '---',
      'lane: L2',
      'title: "Reviewer lane"',
      'state: landed',
      'model: sonnet-5',
      'runner: coordinator',
      'worktree: none',
      'review: passed',
      'depends_on: L1',
      'updated: 2026-09-06T05:10:00Z',
      '---',
      '',
      '# Body of L2',
    ].join('\n'),
    'utf8'
  );

  fs.writeFileSync(
    join(logsDir, '2026-09-06T05-00Z-L1-launch.md'),
    '# Launch log\n',
    'utf8'
  );
  fs.writeFileSync(
    join(logsDir, '2026-09-06T05-10Z-coordinator-review-round-1.md'),
    '# Review log\n',
    'utf8'
  );

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.ok(res.json, 'response has JSON body');
    assert.strictEqual(res.json.board, 'https://claude.ai/code/artifact/sample-board-id');
    assert.ok(res.json.planPath.endsWith('PLAN-2026-09-06-sample-run.md'));
    assert.strictEqual(res.json.lanes.length, 2);

    const l1 = res.json.lanes[0];
    assert.strictEqual(l1.id, 'L1');
    assert.strictEqual(l1.title, 'Writer lane');
    assert.strictEqual(l1.state, 'running');
    assert.strictEqual(l1.model, 'gemini-3.8-flash');
    assert.strictEqual(l1.runner, 'coordinator');
    assert.strictEqual(l1.worktree, '/some/worktree/L1');
    assert.strictEqual(l1.review, 'pending');
    assert.strictEqual(l1.dependsOn, 'none');
    assert.strictEqual(l1.updated, '2026-09-06T05:00:00Z');
    assert.strictEqual(l1.warning, undefined);

    const l2 = res.json.lanes[1];
    assert.strictEqual(l2.id, 'L2');
    assert.strictEqual(l2.state, 'landed');

    assert.strictEqual(res.json.logs.length, 2);
    assert.strictEqual(res.json.logs[0].file, '2026-09-06T05-00Z-L1-launch.md');
    assert.strictEqual(res.json.logs[0].stamp, '2026-09-06T05-00Z');
    assert.strictEqual(res.json.logs[0].laneId, 'L1');
    // Title comes from the file's own first heading ("# Launch log"), not
    // the filename-derived fallback ("launch"), since the file was read.
    assert.strictEqual(res.json.logs[0].title, 'Launch log');

    assert.strictEqual(res.json.logs[1].file, '2026-09-06T05-10Z-coordinator-review-round-1.md');
    assert.strictEqual(res.json.logs[1].stamp, '2026-09-06T05-10Z');
    // "coordinator" is not a lane id (does not match ^L[0-9]+$): laneId is
    // null, not the first hyphen-delimited word.
    assert.strictEqual(res.json.logs[1].laneId, null);
    assert.strictEqual(res.json.logs[1].title, 'Review log');
    assert.strictEqual(res.json.truncated, false);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: lane file with malformed front matter yields state unknown plus warning field', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'malformed-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });

  fs.writeFileSync(
    join(lanesDir, 'L1.md'),
    '---\ntitle: Broken front matter\nstate: running\n',
    'utf8'
  );

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.lanes.length, 1);
    const lane = res.json.lanes[0];
    assert.strictEqual(lane.id, 'L1');
    assert.strictEqual(lane.state, 'unknown');
    assert.strictEqual(lane.warning, 'malformed front matter');
    assert.strictEqual(res.json.board, null);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: parses plan path from INDEX.md when specified', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'custom-plan-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });
  const customPlan = join(fenceRoot, 'custom-folder', 'PLAN-custom.md');

  fs.writeFileSync(
    join(runDir, 'INDEX.md'),
    `# Run\n\nPlan: ${customPlan}\n`,
    'utf8'
  );

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.planPath, customPlan);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Landing review corrections: board link, front matter parity, read safety,
// log entries (parseLogFileName / extractBoardUrl / stripQuotes unit tests,
// plus HTTP-level coverage through the real route).
// ---------------------------------------------------------------------------

test('extractBoardUrl: parses the plain "Lane board: <url>" form', () => {
  const content = '# Run\n\nLane board: https://claude.ai/code/artifact/plain-form\n';
  assert.strictEqual(extractBoardUrl(content), 'https://claude.ai/code/artifact/plain-form');
});

test('extractBoardUrl: parses the real bulleted "- Lane board: <url> (note)" form', () => {
  // Exactly the shape new-run-tree.sh seeds and the coordinator republishes,
  // e.g. /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md.
  const content =
    '## Artifacts\n\n- Rule diagram: pending\n' +
    '- Lane board: https://claude.ai/code/artifact/15dbce12-2843-4bf0-b078-f40a77656fa7 (source: board/lane-board.html, regenerated at each lane event)\n';
  assert.strictEqual(
    extractBoardUrl(content),
    'https://claude.ai/code/artifact/15dbce12-2843-4bf0-b078-f40a77656fa7'
  );
});

test('extractBoardUrl: "pending" (no URL token) yields null', () => {
  assert.strictEqual(extractBoardUrl('- Lane board: pending\n'), null);
});

test('extractBoardUrl: a non-https token yields null', () => {
  assert.strictEqual(extractBoardUrl('- Lane board: http://example.com/insecure\n'), null);
  assert.strictEqual(extractBoardUrl('- Lane board: not-a-url\n'), null);
});

test('extractBoardUrl: no "Lane board:" line at all yields null', () => {
  assert.strictEqual(extractBoardUrl('# Run\n\nnothing here\n'), null);
});

test('stripQuotes: strips one outer pair of double quotes only, matching lane-board.mjs', () => {
  assert.strictEqual(stripQuotes('"Writer lane"'), 'Writer lane');
  // A single-quoted value is left untouched (single quote is not a
  // delimiter in lane-board.mjs either): the quotes are part of the value.
  assert.strictEqual(stripQuotes("'Writer lane'"), "'Writer lane'");
  assert.strictEqual(stripQuotes('unquoted'), 'unquoted');
});

test('parseLaneFrontMatter: reads only the lane: key for id, and normalizes state case-insensitively', () => {
  const content = [
    '---',
    'id: should-be-ignored',
    'lane: L4',
    "title: 'Single quoted title'",
    'state: Running',
    '---',
    '',
    'body',
  ].join('\n');
  const { attrs } = parseLaneFrontMatter(content);
  assert.strictEqual(attrs.lane, 'L4');
  assert.strictEqual(attrs.id, 'should-be-ignored', 'id: key is parsed but the route must never read it for lane id');
  // title kept single-quoted, verbatim (parity with lane-board.mjs stripQuotes)
  assert.strictEqual(attrs.title, "'Single quoted title'");
  assert.strictEqual(attrs.state, 'Running', 'raw attrs keep the file case; normalization happens in the route');
});

test('run route: front matter parity - lane: key wins over an id: key, state is normalized to lowercase', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'parity-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });

  fs.writeFileSync(
    join(lanesDir, 'whatever.md'),
    ['---', 'id: not-the-lane-id', 'lane: L4', 'title: Case Test', 'state: Running', '---', ''].join('\n'),
    'utf8'
  );

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.lanes.length, 1);
    assert.strictEqual(res.json.lanes[0].id, 'L4', 'id comes from lane:, never id:');
    assert.strictEqual(res.json.lanes[0].state, 'running', 'state is reported lowercase');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: front matter parity - a single-quoted state value never matches a known state', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'single-quote-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });

  fs.writeFileSync(
    join(lanesDir, 'L5.md'),
    ['---', 'lane: L5', "state: 'landed'", '---', ''].join('\n'),
    'utf8'
  );

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    // "'landed'" (quotes intact) is not in KNOWN_STATES, matching
    // lane-board.mjs's own single-quote-is-not-a-delimiter behavior.
    assert.strictEqual(res.json.lanes[0].state, 'unknown');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: caps lane files at 50 and reports truncated: true', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'many-lanes-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });
  for (let i = 0; i < 55; i++) {
    fs.writeFileSync(join(lanesDir, `L${i}.md`), `---\nlane: L${i}\nstate: planned\n---\n`, 'utf8');
  }

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.lanes.length, 50);
    assert.strictEqual(res.json.truncated, true);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: caps log files at 200 and reports truncated: true', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'many-logs-run');
  const lanesDir = join(runDir, 'lanes');
  const logsDir = join(runDir, 'logs');
  fs.mkdirSync(lanesDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  for (let i = 0; i < 205; i++) {
    const n = String(i).padStart(3, '0');
    fs.writeFileSync(join(logsDir, `2026-09-06T00-${n}Z-note.md`), `# Note ${n}\n`, 'utf8');
  }

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.logs.length, 200);
    assert.strictEqual(res.json.truncated, true);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: caps bytes read per lane file at 256 KB and reports truncated: true', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'big-lane-file-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });

  const padding = 'x'.repeat(300 * 1024); // 300 KB, over the 256 KB cap
  fs.writeFileSync(
    join(lanesDir, 'L1.md'),
    `---\nlane: L1\nstate: running\n---\n\n${padding}\n`,
    'utf8'
  );

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    // Front matter sits at the very start of the file, well inside the
    // cap, so it still parses correctly even though the tail was cut off.
    assert.strictEqual(res.json.lanes[0].id, 'L1');
    assert.strictEqual(res.json.lanes[0].state, 'running');
    assert.strictEqual(res.json.truncated, true);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('run route: only *.md files are read from lanes/ and logs/', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'non-md-run');
  const lanesDir = join(runDir, 'lanes');
  const logsDir = join(runDir, 'logs');
  fs.mkdirSync(lanesDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(join(lanesDir, 'L1.md'), '---\nlane: L1\nstate: planned\n---\n', 'utf8');
  fs.writeFileSync(join(lanesDir, 'notes.txt'), 'not a lane file', 'utf8');
  fs.writeFileSync(join(logsDir, '2026-09-06T00-00Z-note.md'), '# A note\n', 'utf8');
  fs.writeFileSync(join(logsDir, '.hidden'), 'dotfile', 'utf8');
  fs.writeFileSync(join(logsDir, 'readme.txt'), 'not a log', 'utf8');

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.lanes.length, 1);
    assert.strictEqual(res.json.logs.length, 1);
    assert.strictEqual(res.json.logs[0].file, '2026-09-06T00-00Z-note.md');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Log entries against a fixture copy of a real run tree's logs/ folder
// (tests/fixtures/lane-planner/runs/run-tree-sample/, copied read-only from
// /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/logs/).
// ---------------------------------------------------------------------------

test('parseLogFileName: real coordinator log filenames never get a made-up lane id', () => {
  const coordinatorLaunch = parseLogFileName('2026-09-06T07-45Z-coordinator-launch.md');
  assert.strictEqual(coordinatorLaunch.laneId, null);
  assert.strictEqual(coordinatorLaunch.stamp, '2026-09-06T07-45Z');

  const l6Merge = parseLogFileName('2026-09-06T15-20Z-L6-merge-L2-L3.md');
  assert.strictEqual(l6Merge.laneId, 'L6');
  assert.strictEqual(l6Merge.stamp, '2026-09-06T15-20Z');
});

test('run route: fixture run tree reads log titles from each file\'s first heading', async () => {
  const res = await withReadOnlyFixtureRunTree(async (runDir, fenceRoot) => {
    const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
    try {
      return await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    } finally {
      await cleanup();
    }
  });

  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.json.lanes.length, 1);
  assert.strictEqual(res.json.lanes[0].id, 'L6');

  const byFile = Object.fromEntries(res.json.logs.map((l) => [l.file, l]));

  const coordinatorLog = byFile['2026-09-06T07-45Z-coordinator-launch.md'];
  assert.ok(coordinatorLog, 'coordinator launch log present');
  assert.strictEqual(coordinatorLog.laneId, null);
  assert.strictEqual(coordinatorLog.title, '2026-09-06T07:45Z coordinator: launch');

  const mergeLog = byFile['2026-09-06T15-20Z-L6-merge-L2-L3.md'];
  assert.ok(mergeLog, 'L6 merge log present');
  assert.strictEqual(mergeLog.laneId, 'L6');
  assert.strictEqual(mergeLog.title, '2026-09-06T15:20Z L6: merged L2 and L3');

  const correctionsLog = byFile['2026-09-06T21-50Z-L6-round-1-corrections-landed.md'];
  assert.ok(correctionsLog, 'L6 corrections log present');
  assert.strictEqual(correctionsLog.laneId, 'L6');
  assert.strictEqual(correctionsLog.title, '2026-09-06T21:50Z L6: round 1 corrections landed');
});

/**
 * Copies the checked-in read-only fixture run tree
 * (tests/fixtures/lane-planner/runs/run-tree-sample/) into a fresh temp
 * fence root, calls fn(runDir, fenceRoot), and cleans up. The fixture
 * itself is never written to.
 */
async function withReadOnlyFixtureRunTree(fn) {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'run-tree-sample');
  fs.cpSync(join(FIXTURES_DIR, 'runs', 'run-tree-sample'), runDir, { recursive: true });
  try {
    return await fn(runDir, fenceRoot);
  } finally {
    rmSync(fenceRoot, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Second landing review: symlink escapes. isInsideDir alone is a lexical
// path-string check; it cannot see that a path lexically inside the run
// tree is actually a symlink whose target lives outside it. Every file the
// run route reads (INDEX.md, lanes/*.md, logs/*.md) must refuse a symlink
// outright (lstat, never stat) and independently verify the real path via
// fs.realpathSync.native before reading; directory listings must apply the
// same lstat-based check to every entry.
// ---------------------------------------------------------------------------

test('run route: a symlinked INDEX.md pointing outside the run tree leaks nothing', async () => {
  const fenceRoot = tmpFenceRoot();
  const outsideDir = tmpFenceRoot('lane-planner-symlink-outside-');
  const runDir = join(fenceRoot, 'runs', 'symlink-index-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });

  const secretIndexPath = join(outsideDir, 'SECRET-INDEX.md');
  const secretText =
    '# Run\n\n- Lane board: https://claude.ai/code/artifact/leaked-secret-board (note)\n\nPlan: /some/leaked/PLAN-secret.md\n';
  fs.writeFileSync(secretIndexPath, secretText, 'utf8');
  fs.symlinkSync(secretIndexPath, join(runDir, 'INDEX.md'));

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.board, null, 'no board leaked through the symlink');
    assert.strictEqual(res.json.planPath, null, 'no plan path leaked through the symlink');
    assert.ok(Array.isArray(res.json.warnings) && res.json.warnings.length >= 1, 'a warning is reported');
    assert.ok(
      res.json.warnings.some((w) => w.includes('INDEX.md') && w.toLowerCase().includes('symlink')),
      'the warning names INDEX.md and calls out the symlink'
    );
    const raw = JSON.stringify(res.json);
    assert.ok(!raw.includes('leaked-secret-board'), 'the secret board URL never appears anywhere in the response');
    assert.ok(!raw.includes('leaked/PLAN-secret'), 'the secret plan path never appears anywhere in the response');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('run route: a symlinked lane file is skipped with a warning, never read', async () => {
  const fenceRoot = tmpFenceRoot();
  const outsideDir = tmpFenceRoot('lane-planner-symlink-outside-');
  const runDir = join(fenceRoot, 'runs', 'symlink-lane-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });

  const secretLanePath = join(outsideDir, 'SECRET-LANE.md');
  fs.writeFileSync(secretLanePath, '---\nlane: L9\ntitle: Secret Lane\nstate: running\n---\n', 'utf8');
  fs.symlinkSync(secretLanePath, join(lanesDir, 'L1.md'));
  // A normal lane file alongside it must still parse fully.
  fs.writeFileSync(join(lanesDir, 'L2.md'), '---\nlane: L2\ntitle: Real Lane\nstate: landed\n---\n', 'utf8');

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.lanes.length, 1, 'only the real lane file is parsed');
    assert.strictEqual(res.json.lanes[0].id, 'L2');
    assert.ok(
      res.json.warnings.some((w) => w.includes('lanes/L1.md') && w.toLowerCase().includes('symlink')),
      'a warning names the skipped symlinked lane file'
    );
    const raw = JSON.stringify(res.json);
    assert.ok(!raw.includes('Secret Lane'), 'the symlink target content never appears in the response');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('run route: a symlinked log file is skipped with a warning, never read', async () => {
  const fenceRoot = tmpFenceRoot();
  const outsideDir = tmpFenceRoot('lane-planner-symlink-outside-');
  const runDir = join(fenceRoot, 'runs', 'symlink-log-run');
  const lanesDir = join(runDir, 'lanes');
  const logsDir = join(runDir, 'logs');
  fs.mkdirSync(lanesDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(join(lanesDir, 'L1.md'), '---\nlane: L1\nstate: planned\n---\n', 'utf8');

  const secretLogPath = join(outsideDir, 'SECRET-LOG.md');
  fs.writeFileSync(secretLogPath, '# Secret heading\n', 'utf8');
  fs.symlinkSync(secretLogPath, join(logsDir, '2026-09-06T00-00Z-note.md'));
  // A normal log file alongside it must still parse fully.
  fs.writeFileSync(join(logsDir, '2026-09-06T00-01Z-real-note.md'), '# Real heading\n', 'utf8');

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.logs.length, 1, 'only the real log file is parsed');
    assert.strictEqual(res.json.logs[0].file, '2026-09-06T00-01Z-real-note.md');
    assert.strictEqual(res.json.logs[0].title, 'Real heading');
    assert.ok(
      res.json.warnings.some(
        (w) => w.includes('logs/2026-09-06T00-00Z-note.md') && w.toLowerCase().includes('symlink')
      ),
      'a warning names the skipped symlinked log file'
    );
    const raw = JSON.stringify(res.json);
    assert.ok(!raw.includes('Secret heading'), 'the symlink target content never appears in the response');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('run route: a symlinked directory dropped into lanes/ is skipped with a warning, not traversed', async () => {
  const fenceRoot = tmpFenceRoot();
  const outsideDir = tmpFenceRoot('lane-planner-symlink-outside-');
  const runDir = join(fenceRoot, 'runs', 'symlink-dir-run');
  const lanesDir = join(runDir, 'lanes');
  fs.mkdirSync(lanesDir, { recursive: true });

  const secretDir = join(outsideDir, 'secret-dir');
  fs.mkdirSync(secretDir, { recursive: true });
  fs.writeFileSync(join(secretDir, 'hidden.md'), '---\nlane: L8\nstate: running\n---\n', 'utf8');
  // A directory symlink named with a .md-like folder is an edge case; the
  // realistic one is a plain symlinked directory sitting in lanes/.
  fs.symlinkSync(secretDir, join(lanesDir, 'decoy.md'));
  fs.writeFileSync(join(lanesDir, 'L1.md'), '---\nlane: L1\nstate: planned\n---\n', 'utf8');

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.lanes.length, 1);
    assert.strictEqual(res.json.lanes[0].id, 'L1');
    assert.ok(
      res.json.warnings.some((w) => w.includes('lanes/decoy.md') && w.toLowerCase().includes('symlink')),
      'the symlinked directory entry is called out by name'
    );
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('run route: a regular run tree with no symlinks still parses fully with no warnings', async () => {
  const fenceRoot = tmpFenceRoot();
  const runDir = join(fenceRoot, 'runs', 'no-symlinks-run');
  const lanesDir = join(runDir, 'lanes');
  const logsDir = join(runDir, 'logs');
  fs.mkdirSync(lanesDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(
    join(runDir, 'INDEX.md'),
    '# Run\n\n- Lane board: https://claude.ai/code/artifact/real-board (note)\n',
    'utf8'
  );
  fs.writeFileSync(join(lanesDir, 'L1.md'), '---\nlane: L1\ntitle: Real\nstate: running\n---\n', 'utf8');
  fs.writeFileSync(join(logsDir, '2026-09-06T00-00Z-note.md'), '# A real note\n', 'utf8');

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/run?path=${encodeURIComponent(runDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.board, 'https://claude.ai/code/artifact/real-board');
    assert.strictEqual(res.json.lanes.length, 1);
    assert.strictEqual(res.json.lanes[0].id, 'L1');
    assert.strictEqual(res.json.logs.length, 1);
    assert.strictEqual(res.json.logs[0].title, 'A real note');
    assert.deepStrictEqual(res.json.warnings, []);
    assert.strictEqual(res.json.truncated, false);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// GET /api/lane-planner/plans: lane counting must be fence-aware and scoped
// to the "## Lanes" section (finding 5, 2026-09-06 completion review).
// ---------------------------------------------------------------------------

test('plans: a fenced example header and an appendix header both named "### Lane 9:" are never counted as real lanes', async () => {
  const fenceRoot = tmpFenceRoot();
  const docsDir = join(fenceRoot, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const planText = [
    '# Fake Lane Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 1: Real writer lane',
    '',
    'Setup: Sonnet 5 ' + '·' + ' high ' + '·' + ' Lane: Claude ' + '·' + ' Review: controller',
    '  Claude: Sonnet 5 ' + '·' + ' high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /tmp/fake-lane-test/L1',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: none',
    '',
    'Work order:',
    '',
    '1. Do the real work.',
    '',
    '```text',
    'Example order header a hand written note quotes for illustration:',
    '### Lane 9: Fenced fake lane, must not count',
    '```',
    '',
    '## Appendix',
    '',
    'A worked example kept for reference, past the Lanes section entirely:',
    '',
    '### Lane 9: Appendix fake lane, must not count',
    '',
    'This header lives outside "## Lanes" and must not be counted either.',
    '',
  ].join('\n');
  fs.writeFileSync(join(docsDir, 'PLAN-fake-lane-test.md'), planText, 'utf8');

  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] } });
  try {
    const res = await call('GET', `/api/lane-planner/plans?dir=${encodeURIComponent(docsDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.plans.length, 1);
    const plan = res.json.plans[0];
    assert.strictEqual(plan.title, 'Fake Lane Test');
    assert.strictEqual(plan.lanes.length, 1, 'expected exactly the one real lane, neither fake "Lane 9" counted');
    assert.strictEqual(plan.lanes[0].id, 'L1');
    assert.ok(!plan.lanes.some((l) => l.id === 'L9'), 'the fenced and appendix "### Lane 9:" headers must not appear as a counted lane');
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});

test('plans: a generator with no parsePlanLanes export degrades to zero lanes instead of resurrecting the old bare-regex overcount', async () => {
  const fenceRoot = tmpFenceRoot();
  const docsDir = join(fenceRoot, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(
    join(docsDir, 'PLAN-no-parser.md'),
    '# No Parser Plan\n\n## Lanes\n\nRunner: coordinator\n\n### Lane 1: Real lane\n',
    'utf8'
  );
  const loadGenerator = async () => makeFakeGenerator({ planText: 'unused' });
  const { call, cleanup } = await withServer({ fence: { roots: [fenceRoot] }, loadGenerator });
  try {
    const res = await call('GET', `/api/lane-planner/plans?dir=${encodeURIComponent(docsDir)}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.plans.length, 1);
    assert.deepStrictEqual(res.json.plans[0].lanes, []);
  } finally {
    await cleanup();
    rmSync(fenceRoot, { recursive: true, force: true });
  }
});
