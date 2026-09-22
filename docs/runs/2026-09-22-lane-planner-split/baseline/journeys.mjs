#!/usr/bin/env node
// Scripted journeys and screenshot parity for the Lane Planner app.js split
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md, Interfaces, "Journeys and
// screenshot parity"). Extends capture.mjs: the same headless Chrome over
// the DevTools protocol with a throwaway profile, so Anthony's own browser
// storage is never touched. It never clicks Save, Delete or Confirm, and it
// only runs in the page's own ?mock=1 mode, where every API call goes to the
// in-page mock and nothing is written anywhere.
//
// Fixed conditions: ?mock=1; Date frozen at 2026-09-22T12:00:00Z before any
// page script runs; desktop 1280 by 800 and phone 375 by 812 at scale 1;
// dark color scheme and reduced motion.
//
// Usage:
//   node journeys.mjs --record <dir> [--url <page url> | --serve <repo root>]
//   node journeys.mjs --compare <dir> [--url <page url> | --serve <repo root>]
// --url defaults to http://127.0.0.1:8990/lane-planner?mock=1 and must carry
// mock=1. --serve starts a temporary static server over <repo root>/dashboard
// (and <repo root>/design for /design/) and uses its /lane-planner?mock=1,
// which is how a worktree is checked before it merges.
//
// --record writes journeys.json and the ten screenshots into <dir>.
// --compare exits 1 on any journey fact that differs from <dir>/journeys.json
// or any screenshot where more than 0.1 percent of the pixels differ by more
// than 8 in any color channel (a size change fails too). The new run is kept
// in <dir>/../last-compare/ for inspection.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FROZEN_NOW = '2026-09-22T12:00:00Z';
const PIXEL_CHANNEL_TOLERANCE = 8;
const PIXEL_FRACTION_LIMIT = 0.001;

const VIEWPORTS = {
  desktop: { name: 'desktop', width: 1280, height: 800, mobile: false },
  phone: { name: 'phone', width: 375, height: 812, mobile: true },
};

// The same five states as capture.mjs; each starts from a fresh load with
// cleared page storage.
const SCREEN_STATES = [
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

// Runs in the page before any page script: a frozen clock. `new Date(x)`
// with an argument and Date.parse/UTC keep working normally.
const FREEZE_CLOCK = `(() => {
  const fixed = Date.parse(${JSON.stringify(FROZEN_NOW)});
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
    static now() { return fixed; }
  }
  FrozenDate.parse = RealDate.parse;
  FrozenDate.UTC = RealDate.UTC;
  globalThis.Date = FrozenDate;
})();`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function parseArgs(argv) {
  const opts = { url: 'http://127.0.0.1:8990/lane-planner?mock=1' };
  for (let k = 0; k < argv.length; k += 1) {
    const a = argv[k];
    if (a === '--record') opts.record = path.resolve(argv[++k]);
    else if (a === '--compare') opts.compare = path.resolve(argv[++k]);
    else if (a === '--url') opts.url = argv[++k];
    else if (a === '--serve') opts.serve = path.resolve(argv[++k]);
    else throw new Error(`unexpected argument: ${a}`);
  }
  if (!opts.record === !opts.compare) throw new Error('give exactly one of --record <dir> or --compare <dir>');
  return opts;
}

// ---------------------------------------------------------------------
// Temporary static server (for a worktree that is not the live checkout)
// ---------------------------------------------------------------------

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function startStaticServer(repoRoot) {
  const dashboard = path.join(repoRoot, 'dashboard');
  const design = path.join(repoRoot, 'design');
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file;
    if (pathname === '/lane-planner' || pathname === '/lane-planner/') file = path.join(dashboard, 'lane-planner/index.html');
    else if (pathname.startsWith('/design/')) file = path.join(design, pathname.slice('/design/'.length));
    else file = path.join(dashboard, pathname.slice(1));
    const base = pathname.startsWith('/design/') ? design : dashboard;
    if (!path.resolve(file).startsWith(base + path.sep)) { res.writeHead(404); res.end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ---------------------------------------------------------------------
// DevTools protocol
// ---------------------------------------------------------------------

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
  if (r.exceptionDetails) throw new Error(`page error in ${expression.slice(0, 120)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}

async function waitFor(cdp, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await evaluate(cdp, `Boolean(${expression})`)) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(150);
  }
}

const BOOTED = "document.readyState === 'complete' && document.querySelector('.lp-card') && document.getElementById('plan-id-input')?.value";

async function setViewport(cdp, vp) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: vp.mobile, maxTouchPoints: vp.mobile ? 5 : 1 });
}

async function loadFresh(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(cdp, BOOTED, 120000, 'the page to finish booting');
  await evaluate(cdp, 'try { localStorage.clear(); sessionStorage.clear(); } catch {}');
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitFor(cdp, BOOTED, 120000, 'the page to finish booting after reload');
  await sleep(300);
}

async function key(cdp, keyName, code, keyCode) {
  // Enter carries its text so a focused button activates as with a real key.
  const text = keyName === 'Enter' ? '\r' : undefined;
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: keyCode, text });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: keyCode });
  await sleep(200);
}

async function click(cdp, selector) {
  await evaluate(cdp, `(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error('no element ${selector.replace(/'/g, '')}'); n.click(); })()`);
  await sleep(250);
}

// ---------------------------------------------------------------------
// DOM facts (evaluated in the page)
// ---------------------------------------------------------------------

const FACTS = `(() => {
  const text = (n) => (n ? n.textContent.replace(/\\s+/g, ' ').trim() : null);
  const focusKey = () => {
    const a = document.activeElement;
    if (!a || a === document.body) return 'body';
    return a.getAttribute('data-focus-key') || (a.id ? '#' + a.id : a.tagName.toLowerCase());
  };
  const slots = () => [...document.querySelectorAll('#lane-board [data-slot-uid]')].map((s) => ({
    uid: s.getAttribute('data-slot-uid'),
    empty: s.getAttribute('data-empty'),
    model: text(s.querySelector(':scope > .lp-slot__head .lp-slot__model')),
    selects: [...s.querySelectorAll('select')].filter((sel) => sel.closest('[data-slot-uid]') === s).map((sel) => sel.value),
  }));
  const warnings = () => [...document.querySelectorAll('#lp-main .lp-warning[role="note"], #teams-list .lp-team-card__warnings > *')].map(text);
  return { focusKey, slots, warnings, text };
})()`;

const facts = (cdp, body) => evaluate(cdp, `(() => { const F = ${FACTS}; return (${body})(F); })()`);

// ---------------------------------------------------------------------
// The seven journeys
// ---------------------------------------------------------------------

async function journeyKeyboard(cdp, url) {
  await setViewport(cdp, VIEWPORTS.desktop);
  await loadFresh(cdp, url);
  await evaluate(cdp, "document.getElementById('layouts-menu-btn').focus()");
  await key(cdp, 'Enter', 'Enter', 13);
  const menuOpen = await facts(cdp, `(F) => ({ hidden: document.getElementById('layouts-menu-panel').hidden, expanded: document.getElementById('layouts-menu-btn').getAttribute('aria-expanded'), items: document.querySelectorAll('#layouts-menu-panel button').length })`);
  // Focus moves into the panel first, the way a keyboard user tabs into it.
  // Without this the toggle never loses focus, so menuClosed.focus could not
  // tell "Escape handed focus back" apart from "focus never moved".
  await evaluate(cdp, "document.querySelector('#layouts-menu-panel button').focus()");
  const menuFocused = await facts(cdp, `(F) => ({ focus: F.focusKey() })`);
  await key(cdp, 'Escape', 'Escape', 27);
  const menuClosed = await facts(cdp, `(F) => ({ hidden: document.getElementById('layouts-menu-panel').hidden, expanded: document.getElementById('layouts-menu-btn').getAttribute('aria-expanded'), focus: F.focusKey() })`);
  await evaluate(cdp, "document.querySelector('#model-tray .lp-card').focus()");
  await key(cdp, 'Enter', 'Enter', 13);
  const cardSelected = await facts(cdp, `(F) => ({ selected: [...document.querySelectorAll('#model-tray .lp-card[aria-selected="true"]')].map((c) => c.getAttribute('data-focus-key')), focus: F.focusKey() })`);
  await key(cdp, 'Escape', 'Escape', 27);
  const cardCleared = await facts(cdp, `(F) => ({ selected: document.querySelectorAll('#model-tray .lp-card[aria-selected="true"]').length, focus: F.focusKey() })`);
  return { menuOpen, menuFocused, menuClosed, cardSelected, cardCleared };
}

async function journeyDialog(cdp, url) {
  await setViewport(cdp, VIEWPORTS.desktop);
  await loadFresh(cdp, url);
  // Fill one writer slot first (untitled) so the lane-title gate has a lane to name.
  await evaluate(cdp, "document.querySelector('#model-tray .lp-card:not([aria-label*=\"coordinator only\"])').click()");
  await sleep(200);
  await evaluate(cdp, "document.querySelector('#lane-board .lp-slot[data-empty=\"true\"][data-slot-uid^=\"slot-writer\"]').click()");
  await sleep(300);
  await click(cdp, '#open-write-dialog-btn');
  await sleep(500);
  const open = await facts(cdp, `(F) => ({ open: document.getElementById('write-dialog').open, status: F.text(document.getElementById('write-status-line')), previewDisabled: document.getElementById('write-preview-btn').disabled, confirmDisabled: document.getElementById('write-confirm-btn').disabled, targets: document.getElementById('target-dir-select').options.length })`);
  await click(cdp, '#write-preview-btn');
  await sleep(400);
  const gate = await facts(cdp, `(F) => ({ status: F.text(document.getElementById('write-status-line')), previewShown: !document.getElementById('write-preview-pre').hidden, confirmDisabled: document.getElementById('write-confirm-btn').disabled })`);
  await click(cdp, '#close-write-dialog-btn');
  const closed = await facts(cdp, `(F) => ({ open: document.getElementById('write-dialog').open, focus: F.focusKey() })`);
  return { open, gate, closed };
}

async function journeyDrag(cdp, url) {
  await setViewport(cdp, VIEWPORTS.desktop);
  await loadFresh(cdp, url);
  const result = await evaluate(cdp, `(() => {
    const card = document.querySelector('#model-tray .lp-card:not([aria-label*="coordinator only"])');
    const slot = document.querySelector('#lane-board .lp-slot[data-empty="true"][data-slot-uid]');
    const dt = new DataTransfer();
    const fire = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    fire(card, 'dragstart');
    fire(slot, 'dragenter');
    fire(slot, 'dragover');
    fire(slot, 'drop');
    fire(card, 'dragend');
    return { card: card.getAttribute('data-focus-key'), slot: slot.getAttribute('data-slot-uid') };
  })()`);
  await sleep(300);
  const after = await facts(cdp, '(F) => ({ slots: F.slots(), dragging: document.querySelectorAll("[data-dragging], [data-dragover]").length })');
  return { ...result, ...after };
}

async function journeyTouch(cdp, url) {
  await setViewport(cdp, VIEWPORTS.phone);
  await loadFresh(cdp, url);
  // Scroll so the tray sits near the top of the viewport: the first empty
  // slot is then visible below it, so one touch gesture can reach it.
  const geo = await evaluate(cdp, `(() => {
    const slot = document.querySelector('#lane-board .lp-slot[data-empty="true"][data-slot-uid]');
    const card = document.querySelector('#model-tray .lp-card:not([aria-label*="coordinator only"])');
    card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const tray = document.getElementById('model-tray');
    window.scrollTo(0, Math.round(tray.getBoundingClientRect().top + window.scrollY - 80));
    const c = card.getBoundingClientRect();
    const s = slot.getBoundingClientRect();
    return {
      card: card.getAttribute('data-focus-key'), slot: slot.getAttribute('data-slot-uid'),
      from: { x: Math.round(c.left + c.width / 2), y: Math.round(c.top + c.height / 2) },
      to: { x: Math.round(s.left + Math.min(40, s.width / 2)), y: Math.round(s.top + Math.min(20, s.height / 2)) },
      slotVisible: s.top >= 0 && s.bottom <= innerHeight, cardVisible: c.top >= 0 && c.bottom <= innerHeight,
    };
  })()`);
  const pt = (p) => [{ x: p.x, y: p.y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(geo.from) });
  // Straight down first, then across: the tray's cards allow the browser a
  // horizontal pan (touch-action: pan-x), so a gesture that starts sideways
  // is taken over by the browser (pointercancel), as it is for a real finger.
  const path_ = [];
  for (let k = 1; k <= 8; k += 1) path_.push({ x: geo.from.x, y: Math.round(geo.from.y + ((geo.to.y - geo.from.y) * k) / 8) });
  for (let k = 1; k <= 6; k += 1) path_.push({ x: Math.round(geo.from.x + ((geo.to.x - geo.from.x) * k) / 6), y: geo.to.y });
  for (const p of path_) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(p) });
    await sleep(30);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(400);
  const after = await facts(cdp, '(F) => ({ slots: F.slots(), ghosts: document.querySelectorAll("body > .lp-card").length })');
  return { card: geo.card, slot: geo.slot, slotVisible: geo.slotVisible, cardVisible: geo.cardVisible, ...after };
}

async function loadPreset(cdp) {
  await click(cdp, '#layouts-menu-btn');
  await evaluate(cdp, `(() => {
    const row = [...document.querySelectorAll('#layouts-menu-panel .lp-layouts-menu__row')].find((r) => r.textContent.includes('Last run shape'));
    const btn = row && row.querySelector('button');
    if (!btn) throw new Error('no Last run shape button');
    btn.click();
  })()`);
  await sleep(400);
  await evaluate(cdp, "document.getElementById('layouts-menu-panel').hidden || document.getElementById('layouts-menu-btn').click()");
  await sleep(300);
}

async function journeyPreset(cdp, url) {
  await setViewport(cdp, VIEWPORTS.desktop);
  await loadFresh(cdp, url);
  await loadPreset(cdp);
  return facts(cdp, `(F) => {
    const w = F.warnings();
    return { teams: document.querySelectorAll('#teams-list .lp-team-card').length, slots: F.slots(), warningCount: w.length, warnings: w, planId: document.getElementById('plan-id-input').value };
  }`);
}

async function journeyWritePreview(cdp, url) {
  await setViewport(cdp, VIEWPORTS.desktop);
  await loadFresh(cdp, url);
  await loadPreset(cdp);
  const page = await evaluate(cdp, "({ plan: document.getElementById('plan-preview').textContent, kickoff: document.getElementById('kickoff-preview').textContent })");
  await click(cdp, '#open-write-dialog-btn');
  await sleep(500);
  await click(cdp, '#write-preview-btn');
  await sleep(800);
  const dialog = await facts(cdp, `(F) => ({ status: F.text(document.getElementById('write-status-line')), preview: document.getElementById('write-preview-pre').hidden ? null : document.getElementById('write-preview-pre').textContent, confirmDisabled: document.getElementById('write-confirm-btn').disabled })`);
  await click(cdp, '#close-write-dialog-btn');
  return {
    planMarkdownSha256: sha256(page.plan),
    planMarkdownLength: page.plan.length,
    kickoffPromptSha256: sha256(page.kickoff),
    kickoffPromptLength: page.kickoff.length,
    dialogStatus: dialog.status,
    dialogPreviewSha256: dialog.preview === null ? null : sha256(dialog.preview),
    confirmDisabled: dialog.confirmDisabled,
  };
}

async function journeyChart(cdp, url) {
  await setViewport(cdp, VIEWPORTS.desktop);
  await loadFresh(cdp, url);
  const count = () => facts(cdp, `(F) => ({
    orchestrator: document.querySelectorAll('#team-chart-container .lp-orchestrator-node').length,
    teams: document.querySelectorAll('#team-chart-container .lp-team-group').length,
    lanes: document.querySelectorAll('#team-chart-container .lp-lane-card').length,
    nodes: document.querySelectorAll('#team-chart-container .lp-orchestrator-node, #team-chart-container .lp-team-group, #team-chart-container .lp-lane-card').length,
    edges: document.querySelectorAll('#team-chart-container .lp-team-chart__edge').length,
    planned: document.getElementById('chart-mode-planned').getAttribute('aria-pressed'),
    live: document.getElementById('chart-mode-live').getAttribute('aria-pressed'),
  })`);
  await click(cdp, '#view-toggle-chart');
  await sleep(500);
  const planned = await count();
  await click(cdp, '#chart-mode-live');
  await sleep(600);
  const live = await count();
  await click(cdp, '#chart-mode-planned');
  await sleep(500);
  const back = await count();
  return { planned, live, back };
}

const JOURNEYS = [
  ['1-keyboard', journeyKeyboard],
  ['2-dialog', journeyDialog],
  ['3-drag', journeyDrag],
  ['4-touch', journeyTouch],
  ['5-preset', journeyPreset],
  ['6-write-preview', journeyWritePreview],
  ['7-chart', journeyChart],
];

// ---------------------------------------------------------------------
// PNG decoding and comparison (8-bit RGB or RGBA, non-interlaced, which is
// what Chrome's Page.captureScreenshot writes)
// ---------------------------------------------------------------------

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8;
  let width = 0; let height = 0; let colorType = 0; let bitDepth = 0; let interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const channels = { 2: 3, 6: 4 }[colorType];
  if (bitDepth !== 8 || !channels || interlace) throw new Error(`unsupported PNG (bit depth ${bitDepth}, color type ${colorType}, interlace ${interlace})`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
      }
      line[x] = v & 255;
    }
    for (let x = 0; x < width; x += 1) {
      out[(y * width + x) * 4] = line[x * channels];
      out[(y * width + x) * 4 + 1] = line[x * channels + 1];
      out[(y * width + x) * 4 + 2] = line[x * channels + 2];
      out[(y * width + x) * 4 + 3] = channels === 4 ? line[x * channels + 3] : 255;
    }
    prev = line;
  }
  return { width, height, rgba: out };
}

export function comparePngs(aBuf, bBuf) {
  const a = decodePng(aBuf);
  const b = decodePng(bBuf);
  if (a.width !== b.width || a.height !== b.height) return { ok: false, reason: `size ${a.width}x${a.height} vs ${b.width}x${b.height}` };
  let differing = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    for (let ch = 0; ch < 4; ch += 1) {
      if (Math.abs(a.rgba[i + ch] - b.rgba[i + ch]) > PIXEL_CHANNEL_TOLERANCE) { differing += 1; break; }
    }
  }
  const fraction = differing / (a.width * a.height);
  return { ok: fraction <= PIXEL_FRACTION_LIMIT, reason: `${differing} of ${a.width * a.height} pixels differ (${(fraction * 100).toFixed(3)} percent)`, fraction };
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------

async function run(opts) {
  let server = null;
  let url = opts.url;
  if (opts.serve) {
    server = await startStaticServer(opts.serve);
    url = `http://127.0.0.1:${server.address().port}/lane-planner?mock=1`;
  }
  if (new URL(url).searchParams.get('mock') !== '1') throw new Error(`the page URL must carry ?mock=1 (got ${url})`);

  const outDir = opts.record || path.join(path.dirname(opts.compare), 'last-compare');
  fs.mkdirSync(outDir, { recursive: true });
  const port = 9400 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-journeys-'));
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' });
  const journeys = {};
  const shots = [];
  try {
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`, 20000);
    const page = targets.find((t) => t.type === 'page');
    const cdp = connect(page.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FREEZE_CLOCK });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });

    for (const [name, fn] of JOURNEYS) {
      journeys[name] = await fn(cdp, url);
      console.log(`journey ${name}: recorded`);
    }
    for (const vp of [VIEWPORTS.desktop, VIEWPORTS.phone]) {
      await setViewport(cdp, vp);
      for (const st of SCREEN_STATES) {
        await loadFresh(cdp, url);
        for (const step of st.steps) {
          await evaluate(cdp, step);
          await sleep(400);
        }
        await sleep(600);
        await evaluate(cdp, 'window.scrollTo(0, 0)');
        const { contentSize } = await cdp.send('Page.getLayoutMetrics');
        const height = Math.ceil(Math.max(vp.height, contentSize.height));
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: vp.width, height, scale: 1 },
        });
        const file = `${vp.name}-${st.name}.png`;
        fs.writeFileSync(path.join(outDir, file), Buffer.from(shot.data, 'base64'));
        shots.push(file);
        console.log(`screenshot ${file} (${vp.width}x${height})`);
      }
    }
    cdp.close();
  } finally {
    chrome.kill();
    await sleep(300);
    fs.rmSync(profile, { recursive: true, force: true });
    if (server) server.close();
  }
  const record = { frozenNow: FROZEN_NOW, journeys };
  fs.writeFileSync(path.join(outDir, 'journeys.json'), `${JSON.stringify(record, null, 2)}\n`);

  if (opts.record) {
    console.log(`recorded ${Object.keys(journeys).length} journeys and ${shots.length} screenshots into ${outDir}`);
    return 0;
  }

  const expected = JSON.parse(fs.readFileSync(path.join(opts.compare, 'journeys.json'), 'utf8'));
  let failures = 0;
  for (const [name] of JOURNEYS) {
    if (isDeepStrictEqual(journeys[name], expected.journeys[name])) {
      console.log(`PASS journey ${name}`);
    } else {
      failures += 1;
      console.log(`FAIL journey ${name}\n  expected: ${JSON.stringify(expected.journeys[name])}\n  actual:   ${JSON.stringify(journeys[name])}`);
    }
  }
  for (const file of shots) {
    const base = path.join(opts.compare, file);
    if (!fs.existsSync(base)) { failures += 1; console.log(`FAIL screenshot ${file}: no baseline`); continue; }
    const res = comparePngs(fs.readFileSync(base), fs.readFileSync(path.join(outDir, file)));
    if (res.ok) console.log(`PASS screenshot ${file}: ${res.reason}`);
    else { failures += 1; console.log(`FAIL screenshot ${file}: ${res.reason}`); }
  }
  console.log(failures ? `${failures} difference(s); new run kept in ${outDir}` : `OK: all ${JOURNEYS.length} journeys and ${shots.length} screenshots match ${opts.compare}`);
  return failures ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(parseArgs(process.argv.slice(2)))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`journeys failed: ${err.message}`);
      process.exit(2);
    });
}
