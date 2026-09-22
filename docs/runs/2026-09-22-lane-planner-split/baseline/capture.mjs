#!/usr/bin/env node
// Captures the ten Lane Planner parity screenshots for the app.js split
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md): desktop (1280 px) and phone
// (375 px) widths, five states each. Drives headless Chrome over the
// DevTools protocol with a throwaway profile, so Anthony's own browser
// storage is never touched. Read-only: it opens menus and dialogs but never
// clicks Save, Delete, Preview or Confirm.
//
// Usage:
//   node docs/runs/2026-09-22-lane-planner-split/baseline/capture.mjs [--out <dir>] [--url <page url>]
// Defaults: --out is this script's folder, --url is http://127.0.0.1:8990/lane-planner
//
// Live values (pool percentages, countdowns, today's date in the plan id)
// change between runs, so a parity comparison looks at layout and styling,
// not those numbers.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9400 + Math.floor(Math.random() * 400);

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const k = args.indexOf(name);
  return k >= 0 ? args[k + 1] : fallback;
};
const OUT = path.resolve(opt('--out', __dirname));
const URL_ = opt('--url', 'http://127.0.0.1:8990/lane-planner');

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800, mobile: false },
  { name: 'phone', width: 375, height: 812, mobile: true },
];

// Each state starts from a fresh load with cleared page storage.
const STATES = [
  { name: '1-empty-board', steps: [] },
  {
    name: '2-preset-loaded',
    steps: [
      "document.getElementById('layouts-menu-btn').click()",
      "document.querySelector('[data-focus-key^=\"layouts-load:\"]').click()",
      "document.getElementById('layouts-menu-panel').hidden || document.getElementById('layouts-menu-btn').click()",
    ],
  },
  { name: '3-layouts-menu-open', steps: ["document.getElementById('layouts-menu-btn').click()"] },
  { name: '4-write-dialog-open', steps: ["document.getElementById('open-write-dialog-btn').click()"] },
  { name: '5-team-chart', steps: ["document.getElementById('view-toggle-chart').click()"] },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForJson(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${url}`);
    await sleep(200);
  }
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { ready, send, close: () => ws.close() };
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page error in ${expression}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}

async function waitFor(cdp, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await evaluate(cdp, `Boolean(${expression})`)) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(250);
  }
}

async function loadFresh(cdp) {
  await cdp.send('Page.navigate', { url: URL_ });
  // The collector can stall for a minute or more; allow for it.
  await waitFor(cdp, "document.readyState === 'complete' && document.querySelector('.lp-card') && document.getElementById('plan-id-input')?.value", 600000, 'the page to finish booting');
  await evaluate(cdp, 'try { localStorage.clear(); sessionStorage.clear(); } catch {}');
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitFor(cdp, "document.readyState === 'complete' && document.querySelector('.lp-card') && document.getElementById('plan-id-input')?.value", 600000, 'the page to finish booting after reload');
  await sleep(500);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-capture-'));
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' });
  try {
    const targets = await waitForJson(`http://127.0.0.1:${PORT}/json/list`, 20000);
    const page = targets.find((t) => t.type === 'page');
    const cdp = connect(page.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    for (const vp of VIEWPORTS) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile });
      for (const st of STATES) {
        await loadFresh(cdp);
        for (const step of st.steps) {
          await evaluate(cdp, step);
          await sleep(400);
        }
        await sleep(600);
        const { contentSize } = await cdp.send('Page.getLayoutMetrics');
        const height = Math.ceil(Math.max(vp.height, contentSize.height));
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: vp.width, height, scale: 1 },
        });
        const file = path.join(OUT, `${vp.name}-${st.name}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        console.log(`saved ${file} (${vp.width}x${height})`);
      }
    }
    cdp.close();
  } finally {
    chrome.kill();
    await sleep(300);
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`capture failed: ${err.message}`);
  process.exit(1);
});
