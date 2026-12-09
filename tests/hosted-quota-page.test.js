// Browser test for hosted/index.html, the read-only quota page that reads the
// public snapshot (collector/lib/public-snapshot.js). Not deployed anywhere.
// Skips when Playwright is not installed. Set HOSTED_SCREENSHOT=<path.png> to
// also save a 390 px screenshot of the normal page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toPublicSnapshot } from '../collector/lib/public-snapshot.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = readFileSync(resolve(ROOT, 'hosted/index.html'), 'utf8');
const SECRETS = ['/Users/someone', 'secret-project', 'example-host', 'claude-opus-5-5', 'byModel', 'run claude in'];

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    try {
      return createRequire(import.meta.url)('playwright');
    } catch {
      return null;
    }
  }
}

function sampleStatus() {
  const soon = new Date(Date.now() + 2 * 3600e3).toISOString();
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    dashboardUrl: 'https://example-host.example.ts.net:8990',
    alerts: [{ level: 'warning', text: 'Claude weekly in /Users/someone/Projects/secret-project' }],
    menubar: { text: 'C 63%', tooltip: 'project secret-project' },
    providers: {
      claude: {
        ok: true,
        stale: false,
        lastSuccessAt: new Date(Date.now() - 60e3).toISOString(),
        plan: 'max',
        model: 'claude-opus-5-5',
        error: 'ENOENT: /Users/someone/.claude/secret-project',
        hint: 'run claude in /Users/someone',
        source: 'oauth_api',
        today: { input: 10, output: 20, byModel: { a: 1 } },
        windows: [
          { key: 'five_hour', label: '5-hour', utilization: 63, resetsAt: soon, expired: false },
          { key: 'seven_day', label: 'Weekly', utilization: 100, resetsAt: soon, expired: false, limitReached: true },
          { key: 'seven_day_opus', label: 'Weekly Opus', utilization: 77, resetsAt: '2026-01-01T00:00:00Z', expired: true },
          { key: 'seven_day_sonnet', label: 'Weekly Sonnet', utilization: 41, resetsAt: null, expired: false, suspect: true },
        ],
      },
      codex: {
        ok: true,
        stale: true,
        lastSuccessAt: new Date(Date.now() - 3 * 3600e3).toISOString(),
        plan: 'plus',
        source: 'session_file',
        error: 'read failed at /Users/someone/.codex',
        windows: [{ key: 'primary', label: 'Codex 5-hour', utilization: 55, resetsAt: soon, expired: false }],
      },
      gemini: {
        ok: true,
        stale: false,
        lastSuccessAt: new Date().toISOString(),
        windows: [{ key: 'daily', label: 'Gemini daily', utilization: null, resetsAt: null, expired: false }],
      },
    },
  };
}

function startServer() {
  const state = { body: '', status: 200 };
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/' || path === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    } else if (path === '/status.json') {
      res.writeHead(state.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(state.body);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, state, url: `http://127.0.0.1:${server.address().port}/` })));
}

async function windowRow(page, label) {
  const win = page.locator('.win', { has: page.locator('.label').getByText(label, { exact: true }) });
  return {
    pct: (await win.locator('.pct').textContent()).trim(),
    meta: (await win.locator('.meta').textContent()).trim(),
    meter: await win.locator('[role="meter"]').count(),
    fills: await win.locator('.bar > span').count(),
    valuenow: await win.locator('.bar').getAttribute('aria-valuenow'),
  };
}

test('hosted/status.json is not tracked by git', (t) => {
  const r = spawnSync('git', ['ls-files', 'hosted/status.json'], { cwd: ROOT, encoding: 'utf8' });
  if (r.error || r.status !== 0) return t.skip('git not available');
  assert.equal(r.stdout.trim(), '', 'hosted/status.json must never be committed');
});

test('hosted quota page renders the public snapshot honestly', async (t) => {
  const pw = await loadPlaywright();
  if (!pw) return t.skip('playwright not installed');
  let browser;
  try {
    browser = await pw.chromium.launch();
  } catch (e) {
    // Playwright is optional here; a copy without its browser download is the same case.
    if (/Executable doesn't exist/.test(String(e?.message))) return t.skip('playwright browser not installed');
    throw e;
  }
  const { server, state, url } = await startServer();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    const snap = toPublicSnapshot(sampleStatus());

    await t.test('current and non-current windows', async () => {
      state.status = 200;
      state.body = JSON.stringify(snap);
      await page.goto(url);
      await page.locator('.card').first().waitFor();
      assert.equal(await page.locator('.card').count(), 3);
      assert.deepEqual(await page.locator('.card h2').allTextContents(), ['Claude', 'Codex', 'Gemini']);

      const five = await windowRow(page, '5-hour');
      assert.equal(five.pct, '63%');
      assert.equal(five.meter, 1);
      assert.equal(five.valuenow, '63');
      assert.match(five.meta, /^resets /);

      const weekly = await windowRow(page, 'Weekly');
      assert.equal(weekly.pct, '100%');
      assert.match(weekly.meta, /refusing calls/);

      const cases = [
        ['Weekly Opus', 'expired', '77'],
        ['Weekly Sonnet', 'looks stuck', '41'],
        ['Primary', 'provider stale', '55'],
        ['Daily', 'no reading', null],
      ];
      for (const [label, reason, hidden] of cases) {
        const w = await windowRow(page, label);
        assert.equal(w.pct, '–%', label);
        assert.equal(w.meter, 0, `${label} must not be a meter`);
        assert.equal(w.fills, 0, `${label} must not have a filled bar`);
        assert.equal(w.valuenow, null, label);
        assert.ok(w.meta.startsWith(reason), `${label}: expected "${reason}", got "${w.meta}"`);
        assert.doesNotMatch(w.meta, /refusing calls/);
        if (hidden) assert.ok(!(await page.locator('body').innerText()).includes(`${hidden}%`), `${hidden}% leaked`);
      }
      // Null reset times show nothing.
      assert.equal((await windowRow(page, 'Stuck window')).meta, 'looks stuck');
      assert.equal((await windowRow(page, 'Gemini daily')).meta, 'no reading');

      const text = await page.locator('body').innerText();
      const html = await page.content();
      for (const s of SECRETS) {
        assert.ok(!text.includes(s), `page text contains "${s}"`);
        assert.ok(!html.includes(s), `page HTML contains "${s}"`);
      }
      assert.match(await page.locator('#age').textContent(), /^updated (just now|\d+ min ago)$/);
      assert.equal(await page.locator('#banner').isHidden(), true);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(scrollWidth <= 390, `horizontal scroll at 390 px: scrollWidth ${scrollWidth}`);
      if (process.env.HOSTED_SCREENSHOT) await page.screenshot({ path: process.env.HOSTED_SCREENSHOT, fullPage: true });
    });

    await t.test('old snapshot shows a visible warning', async () => {
      const old = toPublicSnapshot(sampleStatus(), { now: new Date(Date.now() - 40 * 60e3) });
      state.body = JSON.stringify(old);
      await page.goto(url);
      await page.locator('.card').first().waitFor();
      assert.equal(await page.locator('#age').textContent(), 'updated 40 min ago');
      const banner = page.locator('#banner.warn');
      assert.equal(await banner.isVisible(), true);
      assert.match(await banner.textContent(), /no number is shown as current/);
      // Old data is never drawn as headroom: no percent, no meter.
      assert.equal(await page.locator('[role="meter"]').count(), 0);
      assert.doesNotMatch(await page.locator('main, body').first().innerText(), /\b\d+%/);
    });

    await t.test('a frozen status.json exported just now still reads as old', async () => {
      const frozen = toPublicSnapshot(sampleStatus(), { now: new Date() });
      frozen.generatedAt = new Date(Date.now() - 2 * 24 * 3600e3).toISOString();
      state.body = JSON.stringify(frozen);
      await page.goto(url);
      await page.locator('.card').first().waitFor();
      assert.equal(await page.locator('#banner.warn').isVisible(), true);
      assert.equal(await page.locator('[role="meter"]').count(), 0);
      assert.match(await page.locator('body').innerText(), /snapshot old/);
    });

    const failures = [
      ['broken JSON', 200, '{"publicSnapshotSchema": 1, '],
      ['wrong schema', 200, JSON.stringify({ ...snap, publicSnapshotSchema: 2 })],
      ['missing file', 404, ''],
    ];
    for (const [name, status, body] of failures) {
      await t.test(`${name} shows an error instead of cards`, async () => {
        state.status = status;
        state.body = body;
        await page.goto(url);
        const banner = page.locator('#banner.err');
        await banner.waitFor();
        assert.match(await banner.textContent(), /snapshot/);
        assert.equal(await page.locator('.card').count(), 0);
        assert.ok(!(await page.locator('body').innerText()).includes('%'));
      });
    }

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise((ok) => server.close(ok));
  }
});
