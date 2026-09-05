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

test('no element with role="button" contains a nested input, select, textarea, or button (invalid ARIA nesting)', () => {
  // Slot containers nest form controls directly inside themselves (a lane
  // title input, an owned-paths textarea, an effort select, a remove
  // button), so any element role="button" is a live ARIA violation the
  // moment it also holds one of those controls: an element with role
  // "button" must never contain focusable descendants. app.js uses
  // role="group" (a focusable container, not a button) for exactly the two
  // places this applies (renderSlot's and renderReviewerBlock's slot
  // containers), so this file never assigns role="button" to anything.
  const { js } = readAll();
  assert.ok(
    !/role:\s*['"]button['"]/.test(js),
    'app.js assigns role="button" somewhere; a role="button" element must never contain a nested input, select, textarea, or button',
  );
});

test('the write dialog gates Confirm on an overwrite-acknowledgement checkbox when a preview reports an existing file', () => {
  const { html, js } = readAll();
  assert.match(html, /id="write-overwrite-ack"/, 'expected an overwrite-acknowledgement element by id in index.html');
  assert.match(
    html,
    /<input[^>]*type="checkbox"[^>]*id="write-overwrite-ack"[^>]*>|<input[^>]*id="write-overwrite-ack"[^>]*type="checkbox"[^>]*>/,
    'expected the overwrite-acknowledgement element to be a checkbox input',
  );
  assert.match(js, /overwriteAcked/, 'expected app.js to track whether the overwrite has been acknowledged');
  assert.match(js, /previewExists/, 'expected app.js to track whether the latest preview reported an existing file');
});

test('model tray cards use aria-selected, not aria-pressed, since they are role="option" inside a role="listbox"', () => {
  const { js, css } = readAll();
  assert.match(js, /'aria-selected':\s*pressed/, 'expected the model tray card to set aria-selected');
  assert.ok(!/'aria-pressed':\s*pressed/.test(js), 'model tray card should not use aria-pressed (invalid for role="option")');
  assert.match(css, /\.lp-card\[aria-selected="true"\]/, 'expected the selected-card style to key off aria-selected');
});

test('an untitled writer or researcher slot is flagged inline and gates the write dialog', () => {
  const { js } = readAll();
  assert.match(js, /firstUntitledLaneLabel/, 'expected a helper that finds the first filled writer/researcher slot missing a title');
  assert.match(js, /Lane title is required\./, 'expected an inline error message on the lane title field');
  assert.match(js, /aria-invalid/, 'expected the lane title input to carry aria-invalid when empty');
  assert.match(js, /aria-describedby/, 'expected the lane title input to reference its inline error via aria-describedby');
  // The gate must disable both dialog actions, not just Preview.
  assert.match(js, /previewBtn\?\.setAttribute\('disabled'/, 'expected the title gate to disable the Preview button');
  assert.match(js, /confirmBtn\?\.setAttribute\('disabled'/, 'expected the title gate to disable the Confirm button');
});

test('style.css defines --on-accent in both dark theme blocks, not only on bare :root', () => {
  const { css } = readAll();
  const mediaDarkBlock = css.match(/@media \(prefers-color-scheme: dark\)[\s\S]*?\n\s*\}\n\}/);
  const dataThemeDarkBlock = css.match(/:root\[data-theme="dark"\]\s*\{[^}]*\}/);
  assert.ok(mediaDarkBlock, 'expected to find the prefers-color-scheme: dark block');
  assert.ok(dataThemeDarkBlock, 'expected to find the [data-theme="dark"] block');
  assert.match(mediaDarkBlock[0], /--on-accent:\s*#[0-9a-fA-F]{6}/, 'expected --on-accent defined inside the prefers-color-scheme dark block');
  assert.match(dataThemeDarkBlock[0], /--on-accent:\s*#[0-9a-fA-F]{6}/, 'expected --on-accent defined inside the [data-theme="dark"] block');
});

test('a non-zero or missing scriptExitCode is surfaced as a failure, not as plain "Written." success', () => {
  const { js } = readAll();
  assert.match(js, /scriptExitCode\s*!==\s*0/, 'expected the write success handler to check scriptExitCode against 0');
  assert.match(js, /record tree script failed/, 'expected a status message naming the record tree script failure');
});

test('reassigning a writer slot\'s model carries its existing reviewer and effort forward', () => {
  const { js } = readAll();
  assert.match(js, /model\.efforts\.includes\(prev\.effort\)/, 'expected the new model\'s own effort list to be checked before reusing the previous effort');
  assert.match(js, /prev\?\.reviewer/, 'expected the previous reviewer assignment to be reused when present');
});

test('the Integration card selects and every .lp-slot__field select get the same min-height as effort selects', () => {
  const { css } = readAll();
  assert.match(
    css,
    /\.lp-integration select,\s*\.lp-slot__field select\s*\{[\s\S]*?min-height:\s*32px/,
    'expected .lp-integration select and .lp-slot__field select to share a min-height rule with the slot selects',
  );
});

test('the existing-plan picker shows each plan\'s recognized lane count and warns when it is zero', () => {
  const { html, js } = readAll();
  assert.match(js, /laneCount/, 'expected the existing-plan option label to compute a lane count');
  assert.match(js, /\$\{laneCount\}\s*lane/, 'expected the option label to include the lane count, e.g. "(6 lanes)"');
  assert.match(html, /id="existing-plan-zero-lanes-warning"/, 'expected a zero-lanes warning element in index.html');
  assert.match(js, /updateZeroLanesWarning/, 'expected app.js to compute and toggle the zero-lanes warning');
});

// --- round 4 correction fixes -------------------------------------------

test('update mode assigns lane ids by matching board slot titles against the selected file\'s lanes, not positionally', () => {
  const { js } = readAll();
  assert.match(js, /function buildLanesForUpdateMode/, 'expected a dedicated update-mode lane-building function');
  assert.match(js, /function buildLanesForNewMode/, 'expected new mode to keep its own dedicated (positional) lane-building function');
  assert.match(
    js,
    /state\.mode === 'update' \? buildLanesForUpdateMode\(\) : buildLanesForNewMode\(\)/,
    'expected buildLayout to branch on write mode between the two lane-building functions',
  );
  // The integration slot must specifically match the file's lane titled
  // "Integration", not any generically-titled lane.
  assert.match(js, /String\(fl\.title \|\| ''\)\.trim\(\) === 'Integration'/, 'expected the integration file lane to be found by its exact title');
  // An unmatched slot must never reuse an id already spoken for in the
  // file (matched or not) - only a number strictly greater than every file
  // id, which is the actual bug fix.
  assert.match(js, /laneIdNumber/, 'expected a helper to parse the numeric part out of a file lane id');
  assert.match(
    js,
    /Math\.max\(\.\.\.fileIdNums\)\s*:\s*-1\)\s*\+\s*1/,
    'expected new ids to start strictly above the highest id already used in the file',
  );
});

test('app.js tracks the selected existing plan\'s own lanes for update-mode id matching', () => {
  const { js } = readAll();
  assert.match(js, /existingPlanLanes/, 'expected state to carry the selected existing plan\'s lanes array');
});

test('the write dialog shows a distinct titleDiffers warning with its own second acknowledgement checkbox', () => {
  const { html, js } = readAll();
  assert.match(html, /id="write-title-differs-warning"/, 'expected a distinct titleDiffers warning element in index.html');
  assert.match(html, /id="write-title-differs-ack"/, 'expected a second, distinct acknowledgement checkbox by id');
  assert.match(
    html,
    /<input[^>]*type="checkbox"[^>]*id="write-title-differs-ack"[^>]*>|<input[^>]*id="write-title-differs-ack"[^>]*type="checkbox"[^>]*>/,
    'expected the titleDiffers acknowledgement element to be a checkbox input',
  );
  assert.match(html, /I understand these lanes will be rewritten/, 'expected the exact acknowledgement copy');
  assert.match(js, /titleDiffersPending/, 'expected app.js to track whether the latest preview reported titleDiffers');
  assert.match(js, /titleDiffersAcked/, 'expected app.js to track whether the titleDiffers checkbox has been checked');
  // Every preview must reset the checkbox, exactly like the overwrite ack.
  assert.match(js, /titleDiffersAcked = false;\s*\n\s*if \(titleDiffersAckCheckbox\) titleDiffersAckCheckbox\.checked = false;/, 'expected showPreview to reset the titleDiffers checkbox on every preview');
  // Confirm must be gated on it, distinct from (in addition to) the
  // overwrite acknowledgement gate.
  assert.match(js, /titleDiffersPending && !state\.writeDialog\.titleDiffersAcked/, 'expected Confirm to stay disabled until titleDiffers is acknowledged');
});

test('a mock plan exists whose lanes exercise the update-mode id-matching and titleDiffers fixes under ?mock=1', () => {
  const { js } = readAll();
  assert.match(js, /PLAN-role-mix-change\.md/, 'expected a mock plan demonstrating the integration-titled-lane id guard');
  assert.match(js, /PLAN-drift-demo\.md/, 'expected a mock plan demonstrating the titleDiffers warning');
  assert.match(js, /function mockCurrentFileLanes/, 'expected a mock helper simulating a fresh (possibly drifted) read of the file');
});

test('style.css restores --on-accent to #241207 in both dark blocks (not the low-contrast light ink)', () => {
  const { css } = readAll();
  const mediaDarkBlock = css.match(/@media \(prefers-color-scheme: dark\)[\s\S]*?\n\s*\}\n\}/);
  const dataThemeDarkBlock = css.match(/:root\[data-theme="dark"\]\s*\{[^}]*\}/);
  assert.ok(mediaDarkBlock, 'expected to find the prefers-color-scheme: dark block');
  assert.ok(dataThemeDarkBlock, 'expected to find the [data-theme="dark"] block');
  assert.match(mediaDarkBlock[0], /--on-accent:\s*#241207/i, 'expected --on-accent: #241207 inside the prefers-color-scheme dark block');
  assert.match(dataThemeDarkBlock[0], /--on-accent:\s*#241207/i, 'expected --on-accent: #241207 inside the [data-theme="dark"] block');
});

test('the 80-99% pool badge no longer shares --on-accent with the primary button, and both meet 4.5:1 in both themes', () => {
  const { css } = readAll();
  // The badge must not reuse --on-accent (that coupling is exactly the
  // round 3 regression: one token cannot serve both the button, whose
  // background stays bright in both themes, and the badge, whose
  // accent-soft background inverts brightness between themes).
  assert.match(
    css,
    /\.lp-card__pool\[data-level="high"\]\s*\{\s*background:\s*var\(--accent-soft\);\s*color:\s*var\(--on-accent-soft\);/,
    'expected the "high" pool badge to use its own --on-accent-soft token, not --on-accent',
  );
  assert.match(css, /--on-accent-soft:\s*#[0-9a-fA-F]{6}/, 'expected --on-accent-soft to be defined on bare :root');

  // Compute actual WCAG contrast for every color pair this fix touches, in
  // both themes, straight from the file's own hex values - this is the
  // "measure" step the fix requires, not just a token-name check.
  function hexToRgb(hex) {
    const n = parseInt(hex.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function relLum([r, g, b]) {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const [R, G, B] = [f(r), f(g), f(b)];
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  }
  function contrast(hex1, hex2) {
    const L1 = relLum(hexToRgb(hex1));
    const L2 = relLum(hexToRgb(hex2));
    const [hi, lo] = L1 > L2 ? [L1, L2] : [L2, L1];
    return (hi + 0.05) / (lo + 0.05);
  }
  function block(re) {
    const m = css.match(re);
    assert.ok(m, `expected to find block matching ${re}`);
    return m[0];
  }
  function tokensFrom(blockText) {
    const get = (name) => {
      const mm = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(blockText);
      assert.ok(mm, `expected --${name} in block`);
      return mm[1];
    };
    return { accent: get('accent'), onAccent: get('on-accent'), accentSoft: get('accent-soft'), onAccentSoft: get('on-accent-soft') };
  }
  const lightBlock = css.slice(0, css.indexOf('@media (prefers-color-scheme: dark)'));
  const light = tokensFrom(lightBlock);
  const darkBlock = block(/:root\[data-theme="dark"\]\s*\{[^}]*\}/);
  const dark = tokensFrom(darkBlock);

  const lightButton = contrast(light.accent, light.onAccent);
  const darkButton = contrast(dark.accent, dark.onAccent);
  const lightBadge = contrast(light.accentSoft, light.onAccentSoft);
  const darkBadge = contrast(dark.accentSoft, dark.onAccentSoft);

  assert.ok(lightButton >= 4.5, `light-mode primary button contrast ${lightButton.toFixed(2)}:1 must be >= 4.5:1`);
  assert.ok(darkButton >= 4.5, `dark-mode primary button contrast ${darkButton.toFixed(2)}:1 must be >= 4.5:1`);
  assert.ok(lightBadge >= 4.5, `light-mode badge contrast ${lightBadge.toFixed(2)}:1 must be >= 4.5:1`);
  assert.ok(darkBadge >= 4.5, `dark-mode badge contrast ${darkBadge.toFixed(2)}:1 must be >= 4.5:1`);
});

test('touch drag binds pointercancel to the same cleanup as pointerup and only starts a drag past a movement threshold', () => {
  const { js } = readAll();
  assert.match(js, /addEventListener\('pointercancel'/, 'expected a pointercancel listener alongside pointerup');
  assert.match(js, /TOUCH_DRAG_THRESHOLD_PX\s*=\s*8/, 'expected an 8px movement threshold before a touch drag starts');
  assert.match(js, /Math\.hypot\(dx, dy\) < TOUCH_DRAG_THRESHOLD_PX/, 'expected the threshold check to gate starting the ghost/drag');
  // The pointerdown handler itself must not unconditionally preventDefault
  // (that would break a plain tap); only onMove, once dragging, may.
  assert.ok(
    !/ev\.preventDefault\(\);\s*\n\s*const model = modelById\(modelId\);/.test(js),
    'startTouchDrag must not preventDefault before a drag actually starts (that would break tap-to-select)',
  );
});

test('.lp-card allows native horizontal panning so the touch drag threshold does not break tray scrolling', () => {
  const { css } = readAll();
  assert.match(css, /\.lp-card\s*\{[\s\S]*?touch-action:\s*pan-x;/, 'expected .lp-card to declare touch-action: pan-x');
});

test('the Integration card\'s Runner and Coordinator model selects carry stable data-focus-key values', () => {
  const { js } = readAll();
  assert.match(js, /'data-focus-key':\s*'integration-runner'/, 'expected the Runner select to carry data-focus-key="integration-runner"');
  assert.match(js, /'data-focus-key':\s*'integration-coordinator'/, 'expected the Coordinator model select to carry data-focus-key="integration-coordinator"');
});

test('switching to a target folder with no plans clears the existing-plan selection and disables Preview/Confirm', () => {
  const { js } = readAll();
  assert.match(js, /No plans in this folder/, 'expected the picker to show a placeholder when the folder has no plans');
  assert.match(js, /state\.existingPlanPath = null;\s*\n\s*state\.existingPlanLanes = \[\];/, 'expected refreshPlans to clear the existing-plan selection when the list is empty');
  assert.match(
    js,
    /state\.mode === 'update' && !state\.existingPlanPath/,
    'expected the write gating to disable Preview/Confirm in update mode until a plan is selected',
  );
});

test('the always-visible preview pane is labeled as a new-plan preview while in update mode', () => {
  const { js } = readAll();
  assert.match(js, /New plan preview \(the Write dialog shows the real diff for an update\)/, 'expected the update-mode preview label text');
});

test('the write dialog shows the record tree path (runTreePath) next to the target path', () => {
  const { html, js } = readAll();
  assert.match(html, /id="write-target-paths-line"/, 'expected a dedicated element for the target/record-tree path line');
  assert.match(js, /data\.runTreePath/, 'expected showPreview to read runTreePath off the preview response');
  assert.match(js, /Record tree:/, 'expected the record tree path to be labeled distinctly from the target path');
});

test('a failed layout DELETE calls showApiError instead of failing silently', () => {
  const { js } = readAll();
  assert.match(
    js,
    /delRes\.ok[\s\S]{0,80}showApiError\(`Could not delete the saved layout/,
    'expected the Delete button handler to call showApiError on a non-ok DELETE response',
  );
});
