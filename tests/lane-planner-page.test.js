// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const HTML_PATH = path.join(ROOT, 'dashboard/lane-planner/index.html');
const APP_JS_PATH = path.join(ROOT, 'dashboard/lane-planner/app.js');
const STYLE_CSS_PATH = path.join(ROOT, 'dashboard/lane-planner/style.css');

// Unicode escapes on purpose (never the literal character in this file):
// em dash U+2014, en dash U+2013.
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

function readAll() {
  return {
    html: fs.readFileSync(HTML_PATH, 'utf8'),
    js: fs.readFileSync(APP_JS_PATH, 'utf8'),
    css: fs.readFileSync(STYLE_CSS_PATH, 'utf8'),
  };
}

test('the three lane-planner page files exist', () => {
  assert.ok(fs.existsSync(HTML_PATH), `missing ${HTML_PATH}`);
  assert.ok(fs.existsSync(APP_JS_PATH), `missing ${APP_JS_PATH}`);
  assert.ok(fs.existsSync(STYLE_CSS_PATH), `missing ${STYLE_CSS_PATH}`);
});

test('app.js passes node --check', () => {
  execFileSync(process.execPath, ['--check', APP_JS_PATH], { stdio: 'pipe' });
});

test('none of the three files contains an em dash or an en dash', () => {
  const { html, js, css } = readAll();
  for (const [name, text] of [['index.html', html], ['app.js', js], ['style.css', css]]) {
    assert.ok(!text.includes(EM_DASH), `${name} contains an em dash (U+2014)`);
    assert.ok(!text.includes(EN_DASH), `${name} contains an en dash (U+2013)`);
  }
});

test('no external network resource is referenced by any of the three files', () => {
  const { html, js, css } = readAll();
  const externalUrl = /https?:\/\//i;
  for (const [name, text] of [['index.html', html], ['app.js', js], ['style.css', css]]) {
    assert.ok(!externalUrl.test(text), `${name} references an external network resource`);
  }
});

test('index.html references its assets root-absolute, never relatively (served at /lane-planner)', () => {
  const { html } = readAll();
  const attrs = [...html.matchAll(/\b(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(attrs.length > 0, 'expected at least one href/src attribute in index.html');
  for (const value of attrs) {
    assert.ok(
      value.startsWith('/') || value.startsWith('#'),
      `index.html has a non-root-absolute, non-fragment asset reference: "${value}" (page is served at /lane-planner, so a relative path would resolve against the wrong base)`,
    );
  }
});

test('every path referenced in the three files that looks like a local filesystem path stays under this project', () => {
  const { html, js, css } = readAll();
  // Absolute /Users/... paths must only ever point inside this project's
  // families of paths used by the plan (the dashboard repo or the docs
  // record tree); this guards against accidentally hardcoding some other
  // machine-specific or unrelated absolute path into shipped page code.
  const allowedPrefixes = [
    '/Users/anthony/Projects/',
    '/lane-planner/',
    // The record-tree script's real, fixed location (see the plan's fence
    // rule and decisions section) - the mock's runTreeCommand string quotes
    // it verbatim, matching Lane 3's real invocation.
    '/Users/anthony/.claude/scripts/new-run-tree.sh',
  ];
  const pathPattern = /\/Users\/[^\s"'`)]+/g;
  for (const [name, text] of [['index.html', html], ['app.js', js], ['style.css', css]]) {
    const matches = text.match(pathPattern) || [];
    for (const m of matches) {
      assert.ok(
        allowedPrefixes.some((p) => m.startsWith(p)),
        `${name} references an absolute path outside the project: "${m}"`,
      );
    }
  }
});

test('the mock only activates behind the ?mock=1 query flag, never on a response status', () => {
  const { js } = readAll();
  assert.match(
    js,
    /URLSearchParams\(window\.location\.search\)\.get\(['"]mock['"]\)\s*===\s*['"]1['"]/,
    'expected the mock enable check to read the mock=1 query flag',
  );
  // Guard against the earlier "activate on 404" design the coordinator ruled
  // out: the mock must never be selected by inspecting a fetch response's
  // status code.
  assert.ok(
    !/status\s*===\s*404\)\s*return\s*mockFetch/.test(js),
    'app.js still auto-activates the mock on a 404 response instead of the ?mock=1 flag',
  );
  assert.ok(
    !/catch\s*\{\s*return\s*mockFetch/.test(js),
    'app.js still falls back to the mock on a network error instead of showing a visible failure',
  );
});

test('every mutating request declares Content-Type: application/json and X-Lane-Planner: 1', () => {
  const { js } = readAll();
  assert.match(js, /content-type['"]\s*:\s*['"]application\/json['"]/i, 'expected a Content-Type: application/json header');
  assert.match(js, /x-lane-planner['"]\s*:\s*['"]1['"]/i, 'expected an X-Lane-Planner: 1 header');
});

test('index.html carries the required landmarks and accessibility hooks', () => {
  const { html } = readAll();
  const hasMainLandmark = /<main\b/i.test(html) || /role="application"/i.test(html);
  assert.ok(hasMainLandmark, 'expected a <main> element or role="application" region');

  assert.match(html, /id="lane-board"[^>]*aria-label="[^"]+"/, 'expected the lane board region to carry an aria-label');
  assert.match(html, /id="model-tray"[^>]*aria-label="[^"]+"/, 'expected the model tray drop/drag area to carry an aria-label');

  const liveRegionPattern = /aria-live="polite"/;
  assert.match(html, liveRegionPattern, 'expected a live region (aria-live="polite") for warning announcements');
  assert.match(html, /id="warnings-live-region"/, 'expected the warnings live region element by id');
});

test('index.html declares an API error banner for visible (non-mock) failures', () => {
  const { html } = readAll();
  assert.match(html, /id="api-error-banner"/, 'expected an element to show real API failures visibly');
});
