// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { renderLanesPatch, renderNewPlan } from '../dashboard/lane-planner/generator.js';
import { makeTeam } from '../dashboard/lane-planner/catalog.js';
import { checkLayout } from '../dashboard/lane-planner/rules.js';
import { registerFreshGraphHook, resolutions, SPLIT_MODULES } from './helpers/lane-planner-fresh-graph.mjs';

// Before any import of app.js: every freshApp() below gets its own copy of
// app.js and of every module split out of it (see the helper).
registerFreshGraphHook();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const HTML_PATH = path.join(ROOT, 'dashboard/lane-planner/index.html');
const APP_JS_PATH = path.join(ROOT, 'dashboard/lane-planner/app.js');
const STYLE_CSS_PATH = path.join(ROOT, 'dashboard/lane-planner/style.css');
const LANE_PLANNER_DIR = path.join(ROOT, 'dashboard/lane-planner');

// Modules that lived beside app.js before the app.js split plan
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md). They are not part of app.js's
// code, so the source-text assertions below never read them: a pattern that
// only appears in, say, generator.js must not satisfy an app.js assertion.
const SIBLING_MODULES = ['catalog.js', 'dialogs.js', 'generator.js', 'rules.js', 'run-view.js', 'team-chart.js'];

/** Every .js file in dashboard/lane-planner/, sorted by name. */
function allLanePlannerJsFiles() {
  return fs.readdirSync(LANE_PLANNER_DIR)
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => path.join(LANE_PLANNER_DIR, name));
}

/** app.js first, then every module split out of it, sorted by name. */
function appModuleFiles() {
  const rest = allLanePlannerJsFiles()
    .filter((file) => file !== APP_JS_PATH && !SIBLING_MODULES.includes(path.basename(file)));
  return [APP_JS_PATH, ...rest];
}
const FIXTURES_DIR = path.join(ROOT, 'tests', 'fixtures', 'lane-planner');

// Unicode escapes on purpose (never the literal character in this file):
// em dash U+2014, en dash U+2013.
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

function readAll() {
  return {
    html: fs.readFileSync(HTML_PATH, 'utf8'),
    js: appModuleFiles().map((file) => fs.readFileSync(file, 'utf8')).join('\n'),
    css: fs.readFileSync(STYLE_CSS_PATH, 'utf8'),
  };
}

const RUN_VIEW_PATH = path.join(ROOT, 'dashboard/lane-planner/run-view.js');
let createdStubRunView = false;
if (!fs.existsSync(RUN_VIEW_PATH)) {
  fs.writeFileSync(RUN_VIEW_PATH, 'export function mountRunView() {}\n');
  createdStubRunView = true;
}
process.on('exit', () => {
  if (createdStubRunView && fs.existsSync(RUN_VIEW_PATH)) {
    try { fs.unlinkSync(RUN_VIEW_PATH); } catch {}
  }
});

test('the three lane-planner page files exist', () => {
  assert.ok(fs.existsSync(HTML_PATH), `missing ${HTML_PATH}`);
  assert.ok(fs.existsSync(APP_JS_PATH), `missing ${APP_JS_PATH}`);
  assert.ok(fs.existsSync(STYLE_CSS_PATH), `missing ${STYLE_CSS_PATH}`);
});

test('app.js passes node --check', () => {
  execFileSync(process.execPath, ['--check', APP_JS_PATH], { stdio: 'pipe' });
});

test('every lane-planner .js file passes node --check', () => {
  for (const file of allLanePlannerJsFiles()) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});

test('the sibling modules excluded from the app.js source text all exist', () => {
  for (const name of SIBLING_MODULES) {
    assert.ok(fs.existsSync(path.join(LANE_PLANNER_DIR, name)), `missing sibling module ${name}`);
  }
});

test('none of the page files contains an em dash or an en dash', () => {
  const { html, css } = readAll();
  const jsFiles = allLanePlannerJsFiles().map((file) => [path.basename(file), fs.readFileSync(file, 'utf8')]);
  for (const [name, text] of [['index.html', html], ['style.css', css], ...jsFiles]) {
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
  // The gate must disable both dialog actions, not just Preview. Confirm
  // goes through disableConfirmButton() (finding 3, 2026-09-06 completion
  // review), not a direct setAttribute call, so it keeps moving focus off
  // Confirm before disabling it wherever the gate fires.
  assert.match(js, /previewBtn\?\.setAttribute\('disabled'/, 'expected the title gate to disable the Preview button');
  assert.match(js, /function updateWriteGating\(\) \{[\s\S]*?disableConfirmButton\(\);/, 'expected updateWriteGating to disable Confirm through disableConfirmButton()');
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

test('style.css lets .lp-warning wrap its buttons instead of forcing a wide, unscrollable row', () => {
  // Completion review finding H2, 2026-09-06: with two flex:none,
  // white-space:nowrap buttons (Use fallback, Keep anyway) the row's
  // min-content width overflowed a 375px viewport. flex-wrap: wrap lets
  // the buttons drop to a second line instead of forcing horizontal scroll.
  const { css } = readAll();
  const warningBlock = css.match(/\.lp-warning\s*\{([\s\S]*?)\}/);
  assert.ok(warningBlock, 'expected a .lp-warning rule in style.css');
  assert.match(warningBlock[1], /flex-wrap:\s*wrap/, 'expected .lp-warning to declare flex-wrap: wrap');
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

test('style.css: .lp-card__pool-countdown declares no opacity', () => {
  // Completion review finding H-B, 2026-09-06: opacity: 0.85 fades the
  // countdown's inherited pool-badge color toward the badge's own
  // background, dropping the 100 percent badge (danger on danger-soft,
  // light theme) to 3.59:1 and the ok level to 3.50:1 - both under the
  // 4.5:1 small-text minimum. Removing the opacity (and raising the
  // font size off its smallest reading) restores every pool level to
  // at least 4.51:1 in both themes; a source check for the opacity
  // declaration itself is the direct regression guard, since a
  // contrast ratio cannot be read back out of rendered text in this
  // suite's jsdom environment.
  const { css } = readAll();
  const countdownBlock = css.match(/\.lp-card__pool-countdown\s*\{([\s\S]*?)\}/);
  assert.ok(countdownBlock, 'expected a .lp-card__pool-countdown rule in style.css');
  assert.doesNotMatch(countdownBlock[1], /opacity\s*:/, 'expected .lp-card__pool-countdown to declare no opacity');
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

// --- 2026-09-06 completion review findings ------------------------------

test('the Layouts menu row buttons (Load/Delete) declare a real 32px minimum hit target', () => {
  // Medium finding: these rows measured 16.5px tall at 375px, well under a
  // real touch target - same min-height/min-width 32px treatment the
  // steppers and .lp-slot__remove already carry (see the F4 test above).
  const { css } = readAll();
  const m = /\.lp-layouts-menu__row button\s*\{[^}]*\}/.exec(css);
  assert.ok(m, 'expected a CSS rule for .lp-layouts-menu__row button');
  const block = m[0];
  for (const prop of ['min-height', 'min-width']) {
    const mm = new RegExp(`${prop}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(block);
    assert.ok(mm, `expected a declared ${prop} in px for .lp-layouts-menu__row button`);
    assert.ok(parseFloat(mm[1]) >= 32, `.lp-layouts-menu__row button's ${prop} is ${mm[1]}px, must be >= 32px`);
  }
});

test('the Layouts menu Delete button awaits confirmDialog before the DELETE request, and sends nothing on cancel', () => {
  // Medium finding: Delete used to destroy a saved layout with no
  // confirmation. Scoped to the Delete button's own onclick handler (not
  // the whole file), matching how the "Save current as..." handler is
  // isolated further down in this file.
  const { js } = readAll();
  const deleteHandlerMatch = /text: 'Delete',[\s\S]*?onclick: async \(ev\) => \{([\s\S]*?)\n {10}\},\n {8}\}\),/.exec(js);
  assert.ok(deleteHandlerMatch, "expected to find the Layouts menu Delete button's onclick handler");
  const body = deleteHandlerMatch[1];

  const confirmIndex = body.indexOf('await confirmDialog(');
  const deleteFetchIndex = body.search(/apiFetch\([\s\S]*?method: 'DELETE'/);
  assert.ok(confirmIndex !== -1, 'expected the Delete handler to await confirmDialog');
  assert.ok(deleteFetchIndex !== -1, 'expected the Delete handler to still send the DELETE request');
  assert.ok(confirmIndex < deleteFetchIndex, 'expected confirmDialog to be awaited before the DELETE request is sent');

  assert.match(
    body,
    /if \(!confirmed\) \{\s*\n\s*restoreFocus\(`layouts-delete:\$\{item\.name\}`\);\s*\n\s*return;\s*\n\s*\}/,
    'expected a cancel branch that returns without sending the request and restores focus to the row',
  );
  // The cancel branch's own return must come strictly before the DELETE
  // fetch, so a cancel genuinely never reaches it.
  const cancelReturnIndex = body.indexOf('return;');
  assert.ok(cancelReturnIndex !== -1 && cancelReturnIndex < deleteFetchIndex, 'expected the cancel return to precede the DELETE request');
});

test('assignToSlot applies DEFAULTS.writerFallback to a writer slot with no fallback yet, unless it names the assigned model', async () => {
  // Low finding: a preset's writer fallback never reaches a slot because
  // preset writer lanes start out empty (see catalog.js PRESETS); this
  // exercises the fix through the exported pure defaultFallbackFor
  // helper assignToSlot itself calls.
  const { DEFAULTS } = await import('../dashboard/lane-planner/catalog.js');
  const app = await freshApp();
  assert.deepEqual(
    app.defaultFallbackFor('writer', 'gpt-6-luna', null),
    { modelId: DEFAULTS.writerFallback.modelId, effort: DEFAULTS.writerFallback.effort },
    'expected the shared writer fallback default when the slot carries none yet',
  );
  assert.equal(
    app.defaultFallbackFor('writer', DEFAULTS.writerFallback.modelId, null),
    null,
    'expected no fallback when the default names the very model just assigned',
  );
  assert.equal(
    app.defaultFallbackFor('critic', 'gemini-3.8-flash', null),
    null,
    'expected no default fallback for a non-writer role',
  );
  const existing = { modelId: 'opus-5-5', effort: 'low' };
  assert.deepEqual(
    app.defaultFallbackFor('writer', 'gemini-3.8-flash', existing),
    existing,
    'expected an existing fallback to be carried forward untouched, not overwritten by the default',
  );

  // End to end: assignToSlot itself, on a fresh empty writer slot (the
  // exact shape a preset's un-filled writer slot is in), must wire the
  // default through rather than leaving fallback null.
  const slot = app.makeSlot('writer');
  app.state.slots.writer.push(slot);
  app.assignToSlot(slot.uid, 'gpt-6-luna');
  assert.deepEqual(
    app.state.slots.writer[app.state.slots.writer.length - 1].assigned.fallback,
    { modelId: DEFAULTS.writerFallback.modelId, effort: DEFAULTS.writerFallback.effort },
    'expected assignToSlot to apply the default writer fallback to a freshly assigned writer slot',
  );
});

// =========================================================================
// Behavior tests (Lane Planner Follow-ups, F1/F2/F4/F5): drive the real
// module - render it, call the function - instead of source-text regexes
// (decision 4). app.js is a script, not a library: importing it runs
// boot() immediately, which touches `document`, `window`, and
// `localStorage`, so a minimal hand rolled DOM/window stub is installed
// as globals *before* each import. Every render container's
// getElementById lookup returns null in this stub (app.js already
// guards every one of those with `if (!container) return` / optional
// chaining for exactly this reason - see renderTray/renderBoard/
// renderPreview/initWriteDialog), so the module's state-only functions
// (buildLayout, loadPreset, applySavedLayout, and the pure helpers
// exported alongside them) run correctly without a working rendered
// tree. No new dependency: plain object literals only.
// =========================================================================

import { PRESETS } from '../dashboard/lane-planner/catalog.js';

/** Smallest DOM/window/localStorage stub that lets app.js's module-level
 * code (including the auto-invoked boot()) run to completion without
 * throwing: every query returns nothing found, every mutation is a
 * no-op. Installed as globals immediately before each dynamic import of
 * app.js (see freshApp), so boot()'s own top-level `window.location.
 * search` read (MOCK_ENABLED) and `document.getElementById(...)` calls
 * never see a real browser and never render anything - this test file's
 * job is app.js's state and pure-function behavior, not its DOM output. */
function installMinimalDom() {
  const doc = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, hasAttribute() { return false; },
      appendChild() {}, removeChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
      style: {}, focus() {}, blur() {},
    }),
    createTextNode: () => ({}),
    addEventListener: () => {},
    removeEventListener: () => {},
    activeElement: null,
    body: { appendChild() {}, removeChild() {}, contains: () => false },
    documentElement: { setAttribute() {}, removeAttribute() {} },
  };
  globalThis.document = doc;
  globalThis.window = { location: { search: '', origin: 'http://127.0.0.1' } };
  // Node 24 already defines a global `navigator` (read-only accessor);
  // app.js only ever reads `navigator.clipboard`, which is fine left
  // undefined, so this stub does not attempt to redefine the global.
  globalThis.localStorage = {
    _data: new Map(),
    getItem(k) { return this._data.has(k) ? this._data.get(k) : null; },
    setItem(k, v) { this._data.set(k, String(v)); },
    removeItem(k) { this._data.delete(k); },
  };
  // boot() calls setInterval(pollStatus, 60000); a real timer would keep
  // the test process alive after the file's tests finish.
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  return doc;
}

const APP_URL = pathToFileURL(APP_JS_PATH).href;

/** Installs a fresh minimal DOM, then dynamically imports app.js under a
 * cache-busting query string so every test gets its own untouched copy
 * of the module's top-level `state` (a plain static import would share
 * one module instance, and its state, across every test in this file). */
async function freshApp() {
  installMinimalDom();
  return import(`${APP_URL}?t=${Date.now()}-${Math.random()}`);
}

test('each freshApp() gets its own copy of app.js and every split module, while the sibling modules stay shared', async () => {
  const tokenOf = (url) => new URL(url).searchParams.get('t');
  const nameOf = (url) => path.basename(new URL(url).pathname);
  const start = resolutions.length;
  const a = await freshApp();
  const mid = resolutions.length;
  const b = await freshApp();
  const end = resolutions.length;
  assert.notEqual(a, b);
  assert.notEqual(a.state, b.state, 'two freshApp() calls must not share state');

  const splitPresent = appModuleFiles().map((file) => path.basename(file));
  for (const name of splitPresent) assert.ok(SPLIT_MODULES.includes(name), `${name} is not in the split manifest`);

  const graphs = [];
  for (const slice of [resolutions.slice(start, mid), resolutions.slice(mid, end)]) {
    const appUrl = slice.find((r) => nameOf(r.url) === 'app.js' && !r.parent.includes('/dashboard/lane-planner/'))?.url;
    assert.ok(appUrl, 'freshApp() resolved app.js');
    const token = tokenOf(appUrl);
    assert.ok(token);
    const urls = new Map();
    for (const r of slice) {
      const name = nameOf(r.url);
      if (SPLIT_MODULES.includes(name)) {
        assert.equal(tokenOf(r.url), token, `${name} must carry this freshApp()'s token`);
        urls.set(name, r.url);
      } else if (r.url.includes('/dashboard/lane-planner/')) {
        assert.equal(new URL(r.url).search, '', `sibling module ${name} must stay shared (no token)`);
      }
    }
    // Every split module file that exists is part of this graph (app.js
    // re-exports from each of them).
    for (const name of splitPresent) assert.ok(urls.has(name), `${name} was not loaded by freshApp()`);
    graphs.push(urls);
  }
  assert.notEqual(graphs[0].get('app.js'), graphs[1].get('app.js'));

  // Once state.js exists, each app.js must see its own state.js instance.
  if (splitPresent.includes('state.js')) {
    const stateA = await import(graphs[0].get('state.js'));
    const stateB = await import(graphs[1].get('state.js'));
    assert.notEqual(stateA, stateB, 'distinct state.js module instances');
    assert.equal(stateA.state, a.state);
    assert.equal(stateB.state, b.state);
  }
});

// The app.js split plan (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md, fixed
// decision 3) keeps every name app.js exported at commit c92a186, so moving
// code into other modules must re-export each of them from app.js.
const APP_JS_EXPORTS_AT_SPLIT_BASELINE = [
  'addTeam', 'applyChartMode', 'applySavedLayout', 'applyView', 'assignToSlot',
  'buildLayout', 'buildLayoutForSave', 'computeDefaultRunTreePath', 'defaultFallbackFor',
  'deleteTeam', 'fetchJson', 'findSlot', 'formatResetCountdown', 'getChartInstance',
  'getRunTreePath', 'getRunViewInstance', 'handleChartLayoutChange', 'initView',
  'isBoardNotEmpty', 'isOutsideLayoutsMenuClick', 'loadPlanIntoBoard', 'loadPreset',
  'makeSlot', 'makeTeamFallback', 'mockPlan', 'mockRun', 'mountRunView', 'mountTeamChart',
  'ownedPathsDisabledFor', 'parsePlanLanes', 'parsePlanTeams', 'poolBadgeInfo',
  'removeLastRemovableSlot', 'renderTeamsStrip', 'resolveFocusKey', 'runViewFetchJson',
  'serverCountdownText', 'setChartInstanceForTests', 'state', 'stubParsePlanLanes',
  'swapSlotWithFallback', 'tickCountdownNodes', 'toApiLayout', 'toSavedLayoutPayload',
  'VIEW_KEY', 'writeStatusFor',
];

// Names app.js exports only while the split is part way through, because a
// module that has already moved needs one that has not. Each one names the
// section that must remove it again, and the list must be empty once every
// module exists. Section 3 held 'renderAll' here, because warnings.js calls
// it while it was still in app.js; Section 4 moved renderAll into board.js
// and pointed warnings.js there, so the list is empty again.
const APP_JS_TEMPORARY_SPLIT_EXPORTS = [];

// Names app.js exports permanently because of how the split is shaped, not
// because it exported them at the baseline. These are module-level state and
// helpers that stay in app.js with the run-view and chart mounting and the
// plan identity fields, plus the setter a module must use instead of
// assigning one of them (plan Interfaces, setter substitution 2). Section 4
// added the three chart names for board.js; Section 5 added runViewInstance
// and syncPlanIdValidity, which layouts-menu.js reads. Unlike a temporary
// export nothing later removes them, and the plan's Interfaces contract
// table lists all five in app.js's "Must export for other modules" cell.
const APP_JS_SPLIT_STRUCTURE_EXPORTS = ['chartInstance', 'chartMode', 'setChartMode', 'runViewInstance', 'syncPlanIdValidity'];

// Exports that are not functions, and the typeof each one must have.
const APP_JS_NON_FUNCTION_EXPORTS = new Map([
  ['state', 'object'],
  ['VIEW_KEY', 'string'],
  ['chartInstance', 'object'],
  ['chartMode', 'string'],
  ['runViewInstance', 'object'],
]);

test('app.js still exports exactly the names it exported before the split', async () => {
  const app = await freshApp();
  const sortNames = (names) => [...names].sort((a, b) => a.localeCompare(b));
  const expected = [
    ...APP_JS_EXPORTS_AT_SPLIT_BASELINE,
    ...APP_JS_TEMPORARY_SPLIT_EXPORTS,
    ...APP_JS_SPLIT_STRUCTURE_EXPORTS,
  ];
  assert.deepEqual(sortNames(Object.keys(app)), sortNames(expected));
  for (const name of expected) {
    assert.equal(typeof app[name], APP_JS_NON_FUNCTION_EXPORTS.get(name) || 'function', `${name} has the wrong type`);
  }
  assert.equal(typeof app.state, 'object');
  assert.equal(typeof app.VIEW_KEY, 'string');
});

test('every extra app.js export is really used by a module that has already moved', () => {
  const extras = [...APP_JS_TEMPORARY_SPLIT_EXPORTS, ...APP_JS_SPLIT_STRUCTURE_EXPORTS];
  for (const name of extras) {
    assert.ok(!APP_JS_EXPORTS_AT_SPLIT_BASELINE.includes(name), `${name} is a baseline export, not an extra one`);
  }
  const others = appModuleFiles().filter((file) => path.basename(file) !== 'app.js');
  for (const name of extras) {
    const importers = others.filter((file) => {
      const src = fs.readFileSync(file, 'utf8');
      const line = new RegExp(String.raw`^import\s*\{[^}]*\b${name}\b[^}]*\}\s*from\s*'\./app\.js';`, 'm');
      return line.test(src);
    });
    assert.ok(importers.length > 0, `${name} is exported from app.js for no split module; remove it`);
  }
});

test('F1: buildLayout/toApiLayout never include a lane without a modelId, and never carry emptySlots', async () => {
  const app = await freshApp();
  app.loadPreset(PRESETS[0]);
  const layout = app.buildLayout();
  for (const lane of layout.lanes) {
    assert.ok(lane.modelId, `lane ${lane.id} (${lane.role}) has no modelId`);
  }
  const wire = app.toApiLayout(layout);
  assert.ok(!('emptySlots' in wire), 'the preview/write wire layout must never carry emptySlots');
  for (const lane of wire.lanes) {
    assert.ok(lane.modelId, `wire lane ${lane.id} (${lane.role}) has no modelId`);
    assert.ok(!('_slotUid' in lane), 'wire lanes must not carry the internal _slotUid');
  }
});

test('F1: buildLayoutForSave counts each role\'s empty slots separately from lanes, and toApiLayout strips it', async () => {
  const app = await freshApp();
  app.loadPreset(PRESETS[0]);
  // The "Last run shape" preset: one filled Opus 5 critic, four empty
  // writer slots, one empty researcher slot (see catalog.js PRESETS).
  const saved = app.buildLayoutForSave();
  assert.deepEqual(saved.emptySlots, { critic: 0, writer: 4, researcher: 1 });
  for (const lane of saved.lanes) {
    assert.ok(lane.modelId, `saved layout must never put a null-model placeholder into lanes (lane ${lane.id})`);
  }
  assert.ok(!('emptySlots' in app.toApiLayout(saved)), 'toApiLayout must strip emptySlots even from a save-shaped layout');
});

test('F1: saving the preset shape and loading it back restores the same slot counts per role', async () => {
  const app = await freshApp();
  app.loadPreset(PRESETS[0]);
  const wireSaved = app.toSavedLayoutPayload(app.buildLayoutForSave());
  // Round trip through JSON, like the real PUT/GET pair does.
  const reloaded = JSON.parse(JSON.stringify(wireSaved));

  const fresh = await freshApp();
  fresh.applySavedLayout(reloaded);
  assert.equal(fresh.state.slots.critic.length, 1);
  assert.equal(fresh.state.slots.critic.filter((s) => s.assigned).length, 1);
  assert.equal(fresh.state.slots.writer.length, 4);
  assert.equal(fresh.state.slots.writer.filter((s) => s.assigned).length, 0);
  assert.equal(fresh.state.slots.researcher.length, 1);
  assert.equal(fresh.state.slots.researcher.filter((s) => s.assigned).length, 0);
});

test('F1/item 5: loadPreset and applySavedLayout both carry a slot\'s fallback and agents fields', async () => {
  // A local stand-in preset shape carrying fallback/agents on a writer
  // lane (per the coordinator's 2026-09-06 ruling item 4: real
  // catalog.js PRESETS do not carry these yet).
  const localPreset = {
    id: 'local-test-preset',
    label: 'Local test preset',
    lanes: [
      {
        role: 'writer',
        title: 'The page',
        modelId: 'gemini-3.8-flash',
        effort: 'high',
        fallback: { modelId: 'sonnet-5', effort: 'high' },
        agents: 'none',
      },
    ],
  };
  const app = await freshApp();
  app.loadPreset(localPreset);
  assert.equal(app.state.slots.writer.length, 1);
  assert.deepEqual(app.state.slots.writer[0].assigned.fallback, { modelId: 'sonnet-5', effort: 'high' });
  assert.equal(app.state.slots.writer[0].assigned.agents, 'none');

  // And the same fields survive a save/load round trip.
  const wireSaved = app.toSavedLayoutPayload(app.buildLayoutForSave());
  const reloaded = JSON.parse(JSON.stringify(wireSaved));
  const fresh = await freshApp();
  fresh.applySavedLayout(reloaded);
  assert.deepEqual(fresh.state.slots.writer[0].assigned.fallback, { modelId: 'sonnet-5', effort: 'high' });
  assert.equal(fresh.state.slots.writer[0].assigned.agents, 'none');
});

test('F1: an empty slot placeholder is never assigned a model on load (the applySavedLayout guard)', async () => {
  const app = await freshApp();
  // A malformed/older saved layout that (incorrectly) put a null-model
  // lane straight into `lanes` must still never produce an "assigned"
  // slot with no real model - the defense-in-depth guard in
  // applySavedLayout (see its own comment).
  app.applySavedLayout({
    schemaVersion: 1,
    title: 'T', planId: 'p', targetDocsDir: '/tmp', mode: 'new', existingPlanPath: null,
    runner: 'coordinator', coordinator: { modelId: 'fable-5-1' },
    lanes: [{ id: null, role: 'writer', modelId: null }],
    overrides: [],
  });
  assert.equal(app.state.slots.writer.length, 1);
  assert.equal(app.state.slots.writer[0].assigned, null);
});

test('F2: resolveFocusKey sends Keep anyway\'s vanished button focus to that warning\'s own slot box', async () => {
  const app = await freshApp();
  const present = new Set(['slot:slot-writer-3', 'stepper-add:writer', 'stepper-remove:writer']);
  assert.equal(app.resolveFocusKey('keep:slot-writer-3:pool-full', present), 'slot:slot-writer-3');
});

test('F2: resolveFocusKey sends a removed slot\'s focus to a surviving sibling slot, then to the stepper', async () => {
  const app = await freshApp();
  // Sibling slot-writer-5 still stands: prefer it over the stepper.
  const withSibling = new Set(['slot:slot-writer-5', 'stepper-add:writer', 'stepper-remove:writer']);
  assert.equal(app.resolveFocusKey('slot:slot-writer-3', withSibling), 'slot:slot-writer-5');
  // Nothing left in the column but the steppers: fall back to Add, then
  // Remove.
  const stepperOnly = new Set(['stepper-add:writer', 'stepper-remove:writer']);
  assert.equal(app.resolveFocusKey('slot:slot-writer-3', stepperOnly), 'stepper-add:writer');
  const removeOnly = new Set(['stepper-remove:writer']);
  assert.equal(app.resolveFocusKey('slot:slot-writer-3', removeOnly), 'stepper-remove:writer');
  // Nothing survives at all: no forced focus.
  assert.equal(app.resolveFocusKey('slot:slot-writer-3', new Set()), null);
});

test('F2: resolveFocusKey sends a now-disabled Remove stepper\'s own focus to its column\'s Add stepper', async () => {
  const app = await freshApp();
  // Reproduces the real bug this order caught: removing a column's last
  // slot via the "-" stepper leaves that same stepper disabled (see
  // renderColumn: `disabled: list.length === 0`). restoreFocus excludes
  // a disabled element from "present" before calling this resolver (see
  // its own comment), so the resolver is asked to resolve starting from
  // the stepper-remove key itself, exactly as if it had vanished - not
  // from the slot's own key, since focus was on the stepper (the
  // control the user actually clicked), not on the slot.
  assert.equal(app.resolveFocusKey('stepper-remove:critic', new Set(['stepper-add:critic'])), 'stepper-add:critic');
});

test('F2: resolveFocusKey walks a nested control key (remove/title/effort/paths/fallback/agents) up to its slot box', async () => {
  const app = await freshApp();
  const present = new Set(['slot:slot-writer-2']);
  for (const nested of ['slot-remove:slot-writer-2', 'slot-title:slot-writer-2', 'slot-effort:slot-writer-2', 'slot-paths:slot-writer-2', 'slot-fallback-model:slot-writer-2', 'slot-fallback-effort:slot-writer-2', 'slot-agents:slot-writer-2']) {
    assert.equal(app.resolveFocusKey(nested, present), 'slot:slot-writer-2', `expected ${nested} to fall back to the slot box`);
  }
  // A reviewer sub-slot key falls back to its writer's own outer box.
  assert.equal(app.resolveFocusKey('slot:slot-writer-2:reviewer', present), 'slot:slot-writer-2');
});

test('F2: resolveFocusKey is a no-op when the exact key still exists', async () => {
  const app = await freshApp();
  assert.equal(app.resolveFocusKey('slot:slot-writer-1', new Set(['slot:slot-writer-1'])), 'slot:slot-writer-1');
  assert.equal(app.resolveFocusKey(null, new Set(['slot:slot-writer-1'])), null);
});

test('F5: ownedPathsDisabledFor is false outside update mode, and false with no title match', async () => {
  const app = await freshApp();
  assert.equal(app.ownedPathsDisabledFor('new', [{ id: 'L1', title: 'The page' }], 'The page'), false);
  assert.equal(app.ownedPathsDisabledFor('update', [], 'The page'), false);
  assert.equal(app.ownedPathsDisabledFor('update', [{ id: 'L1', title: 'Some other lane' }], 'The page'), false);
  assert.equal(app.ownedPathsDisabledFor('update', [{ id: 'L1', title: 'The page' }], ''), false);
});

test('F5: ownedPathsDisabledFor is true only when the slot\'s title matches an existing non-Integration file lane in update mode', async () => {
  const app = await freshApp();
  assert.equal(app.ownedPathsDisabledFor('update', [{ id: 'L1', title: 'The page' }], 'The page'), true);
  assert.equal(app.ownedPathsDisabledFor('update', [{ id: 'L1', title: 'The page' }], '  The page  '), true);
  // "Integration" is never a writer's own title match, even if it were
  // typed verbatim into a writer slot's title field.
  assert.equal(app.ownedPathsDisabledFor('update', [{ id: 'L2', title: 'Integration' }], 'Integration'), false);
});

test('F4: .lp-slot__remove and every text input inside .lp-integration declare a real 32px minimum hit target', () => {
  const { css } = readAll();
  function block(re, label) {
    const m = re.exec(css);
    assert.ok(m, `expected to find a CSS rule for ${label}`);
    return m[0];
  }
  function pxAtLeast32(cssBlockText, prop, label) {
    const m = new RegExp(`${prop}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(cssBlockText);
    assert.ok(m, `expected a declared ${prop} in px for ${label}`);
    const value = parseFloat(m[1]);
    assert.ok(value >= 32, `${label}'s ${prop} is ${value}px, must be >= 32px`);
  }
  const removeBlock = block(/\.lp-slot__remove\s*\{[^}]*\}/, '.lp-slot__remove');
  pxAtLeast32(removeBlock, 'min-width', '.lp-slot__remove');
  pxAtLeast32(removeBlock, 'min-height', '.lp-slot__remove');

  const integrationInputBlock = block(/\.lp-integration input\[type="text"\]\s*\{[^}]*\}/, '.lp-integration input[type="text"]');
  pxAtLeast32(integrationInputBlock, 'min-height', '.lp-integration input[type="text"]');
});

test('dialogs.js: the page modules import promptDialog/confirmDialog/isDialogOpen and no longer call the native window.prompt/confirm/alert', () => {
  const { js } = readAll();
  // One assertion per name rather than one fixed import line: the split
  // spread these three across app.js, layouts-menu.js and write-dialog.js,
  // and each must still come from dialogs.js.
  for (const name of ['promptDialog', 'confirmDialog', 'isDialogOpen']) {
    assert.match(
      js,
      new RegExp(String.raw`import\s*\{[^}]*\b${name}\b[^}]*\}\s*from\s*['"]\./dialogs\.js['"]`),
      `expected a page module to import ${name} from dialogs.js`,
    );
  }
  assert.ok(!/window\.prompt\(/.test(js), 'app.js still calls window.prompt');
  assert.ok(!/window\.confirm\(/.test(js), 'app.js still calls window.confirm');
  assert.ok(!/window\.alert\(/.test(js), 'app.js still calls window.alert');
  assert.match(js, /await confirmDialog\(/, 'expected the slot-remove confirmation to use confirmDialog');
  assert.match(js, /await promptDialog\(/, 'expected the Save current as... flow to use promptDialog');
  // promptDialog's own `pattern` option already guarantees a resolved
  // name matches LAYOUT_NAME_RE (see dialogs.js), so app.js must not
  // carry a second, unreachable invalid-name re-check (2026-09-06
  // landing review finding) - alertDialog has no remaining call site.
  assert.ok(!/alertDialog/.test(js), 'app.js should no longer reference alertDialog (the unreachable invalid-name branch was removed)');
  // Scoped to the "Save current as..." button's own onclick handler
  // (not the whole file): mockFetch's PUT /layouts/:name handler has its
  // own, still-legitimate `LAYOUT_NAME_RE.test(name)` server-side check,
  // which a whole-file assertion would wrongly also flag.
  const saveHandlerMatch = /text: 'Save current as\.\.\.'[\s\S]*?onclick: async \(ev\) => \{([\s\S]*?)\n {6}\},\n {4}\}\),/.exec(js);
  assert.ok(saveHandlerMatch, 'expected to find the Save current as... button\'s onclick handler');
  // Checks for the actual re-check call, not the identifier: a comment
  // inside this handler legitimately names LAYOUT_NAME_RE to explain why
  // no re-check is needed.
  assert.ok(
    !/LAYOUT_NAME_RE\.test\(/.test(saveHandlerMatch[1]),
    'the unreachable client-side LAYOUT_NAME_RE.test(...) re-check in the Save current as... handler must be removed',
  );
});

test('isOutsideLayoutsMenuClick: a target inside an open dialog is never an outside click, even if it would otherwise qualify', async () => {
  const app = await freshApp();
  const panel = { contains: () => false }; // target is not inside the panel
  const btn = {}; // target is not the toggle button either
  const target = {};
  // The two real-bug cases from the 2026-09-06 landing review: a click
  // whose own target resolves inside an open <dialog> (dialogs.js's
  // promptDialog appended to document.body, a sibling of the panel),
  // and, belt-and-braces, any click at all while a dialog is open.
  assert.equal(app.isOutsideLayoutsMenuClick(target, panel, btn, true, false), false, 'a target inside an open dialog must never count as outside');
  assert.equal(app.isOutsideLayoutsMenuClick(target, panel, btn, false, true), false, 'any click while a dialog is open must never count as outside');
  assert.equal(app.isOutsideLayoutsMenuClick(target, panel, btn, true, true), false, 'both conditions together must still not count as outside');
});

test('isOutsideLayoutsMenuClick: the toggle button and anything inside the panel are never outside clicks, absent a dialog', async () => {
  const app = await freshApp();
  const btn = { id: 'the-btn' };
  const panelContainsTarget = { contains: (t) => t === 'inside-target' };
  assert.equal(app.isOutsideLayoutsMenuClick(btn, panelContainsTarget, btn, false, false), false, 'the toggle button itself is never outside');
  assert.equal(app.isOutsideLayoutsMenuClick('inside-target', panelContainsTarget, btn, false, false), false, 'a target the panel contains is never outside');
});

test('isOutsideLayoutsMenuClick: a genuinely unrelated target with no dialog open is an outside click', async () => {
  const app = await freshApp();
  const btn = { id: 'the-btn' };
  const panel = { contains: () => false };
  assert.equal(app.isOutsideLayoutsMenuClick({ id: 'somewhere-else' }, panel, btn, false, false), true);
});

// --- 2026-09-06 second landing review finding -----------------------

test('resolveFocusKey: a deleted saved layout\'s Delete key falls back to the next remaining saved layout\'s Load key, excluding the preset', async () => {
  const app = await freshApp();
  const presetLoadKey = `layouts-load:${PRESETS[0].id}`;
  const present = new Set([presetLoadKey, 'layouts-load:other-saved', 'layouts-delete:other-saved', 'layouts-save']);
  assert.equal(
    app.resolveFocusKey('layouts-delete:the-one-just-deleted', present),
    'layouts-load:other-saved',
    'expected the fallback to prefer a surviving saved layout\'s own Load key over the preset\'s',
  );
});

test('resolveFocusKey: a deleted saved layout\'s Delete key falls back to layouts-save when no saved layout remains', async () => {
  const app = await freshApp();
  const presetLoadKey = `layouts-load:${PRESETS[0].id}`;
  // Only the built in preset's Load key and Save current as... survive -
  // the preset is never a "saved" layout, so this must skip past it.
  const present = new Set([presetLoadKey, 'layouts-save']);
  assert.equal(app.resolveFocusKey('layouts-delete:the-only-one', present), 'layouts-save');
});

test('resolveFocusKey: a gone Load key (saved layout or preset) falls back to layouts-save', async () => {
  const app = await freshApp();
  assert.equal(app.resolveFocusKey('layouts-load:some-saved-layout', new Set(['layouts-save'])), 'layouts-save');
  assert.equal(app.resolveFocusKey(`layouts-load:${PRESETS[0].id}`, new Set(['layouts-save'])), 'layouts-save');
});

test('resolveFocusKey: a gone layouts-save key falls back to the Layouts toggle button', async () => {
  const app = await freshApp();
  assert.equal(app.resolveFocusKey('layouts-save', new Set(['layouts-toggle'])), 'layouts-toggle');
});

/** A DOM with real fake elements (see makeFakeElement) for just the two
 * Layouts menu ids, and a document that records its keydown listeners
 * with their capture flag so a dispatch can replay the browser's own
 * ordering: capture-phase listeners first, in registration order, then
 * bubble-phase ones, stopping the moment a handler calls
 * ev.stopPropagation(). That ordering is the whole point of the Escape
 * handler below, which registers with capture so it beats the
 * bubble-phase global selection-clearing listener registered at module
 * load. Everything else boot() touches resolves to null, so renderAll
 * and friends take their existing "container missing, no-op" path. */
function installLayoutsMenuDom() {
  const registry = new Map();
  const MENU_IDS = new Set(['layouts-menu-panel', 'layouts-menu-btn']);
  const keydown = [];
  const doc = {
    activeElement: null,
    documentElement: { setAttribute() {}, removeAttribute() {} },
    // isDialogOpen() reads document.querySelector('dialog[open]'); this
    // flag is what the "a dialog owns Escape first" test flips.
    openDialog: null,
    getElementById(id) {
      if (!MENU_IDS.has(id)) return null;
      if (!registry.has(id)) registry.set(id, makeFakeElement(id, doc));
      return registry.get(id);
    },
    querySelector(sel) { return sel === 'dialog[open]' ? doc.openDialog : null; },
    querySelectorAll: () => [],
    createElement: () => makeFakeElement('created', doc),
    createTextNode: () => ({}),
    addEventListener(type, fn, opts) {
      if (type !== 'keydown') return;
      keydown.push({ fn, capture: opts === true || !!(opts && opts.capture === true) });
    },
    removeEventListener: () => {},
    /** Replays one keydown through the recorded listeners in browser order. */
    async dispatchKey(key) {
      let stopped = false;
      const ev = { key, stopPropagation() { stopped = true; }, preventDefault() {} };
      for (const phase of [true, false]) {
        for (const l of keydown) {
          if (stopped) return ev;
          if (l.capture === phase) await l.fn(ev);
        }
      }
      return ev;
    },
  };
  doc.body = makeFakeElement('body', doc);
  doc.activeElement = doc.body;
  globalThis.document = doc;
  globalThis.window = { location: { search: '', origin: 'http://127.0.0.1' } };
  globalThis.localStorage = {
    _data: new Map(),
    getItem(k) { return this._data.has(k) ? this._data.get(k) : null; },
    setItem(k, v) { this._data.set(k, String(v)); },
    removeItem(k) { this._data.delete(k); },
  };
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  return doc;
}

/** Imports a fresh app.js against installLayoutsMenuDom, then puts the
 * Layouts menu in its open state the way toggleLayoutsMenu(true) leaves
 * it (toggleLayoutsMenu is module-private, so the test sets the two
 * attributes it owns rather than reaching for it). */
async function freshAppWithOpenLayoutsMenu() {
  const doc = installLayoutsMenuDom();
  const app = await import(`${APP_URL}?t=${Date.now()}-${Math.random()}`);
  const panel = doc.getElementById('layouts-menu-panel');
  const btn = doc.getElementById('layouts-menu-btn');
  panel.removeAttribute('hidden');
  btn.setAttribute('aria-expanded', 'true');
  btn.focus();
  doc.activeElement = doc.body;   // focus has since moved into the panel
  return { app, doc, panel, btn };
}

test('Escape closes the open Layouts menu, clears aria-expanded and returns focus to the toggle', async () => {
  const { doc, panel, btn } = await freshAppWithOpenLayoutsMenu();
  await doc.dispatchKey('Escape');
  assert.equal(panel.hasAttribute('hidden'), true, 'the panel must be hidden again');
  assert.equal(btn.getAttribute('aria-expanded'), 'false', 'the toggle must report the menu closed');
  assert.equal(doc.activeElement, btn, 'focus must come back to #layouts-menu-btn');
});

test('Escape with the Layouts menu open closes only the menu; the next Escape clears the selection as before', async () => {
  const { app, doc, panel } = await freshAppWithOpenLayoutsMenu();
  app.state.selectedCardId = 'card:opus-5';
  await doc.dispatchKey('Escape');
  assert.equal(panel.hasAttribute('hidden'), true, 'the first Escape closes the menu');
  assert.equal(app.state.selectedCardId, 'card:opus-5',
    'one Escape must not both close the menu and clear the selection');
  await doc.dispatchKey('Escape');
  assert.equal(app.state.selectedCardId, null,
    'with the menu shut, Escape must clear the selection exactly as it did before');
});

test('Escape with the Layouts menu already closed leaves the menu alone and still clears the selection', async () => {
  const doc = installLayoutsMenuDom();
  const app = await import(`${APP_URL}?t=${Date.now()}-${Math.random()}`);
  const panel = doc.getElementById('layouts-menu-panel');
  const btn = doc.getElementById('layouts-menu-btn');
  panel.setAttribute('hidden', '');
  btn.setAttribute('aria-expanded', 'false');
  app.state.selectedSlotUid = 'slot-writer-1';
  doc.activeElement = doc.body;
  await doc.dispatchKey('Escape');
  assert.equal(app.state.selectedSlotUid, null, 'the global Escape must still clear a selected slot');
  assert.equal(doc.activeElement, doc.body, 'a closed menu must not steal focus to its toggle');
});

test('Escape while a dialog is open leaves the Layouts menu open, so the dialog closes first', async () => {
  const { doc, panel, btn } = await freshAppWithOpenLayoutsMenu();
  doc.openDialog = makeFakeElement('some-dialog', doc);
  await doc.dispatchKey('Escape');
  assert.equal(panel.hasAttribute('hidden'), false,
    'a dialog opened over the menu owns Escape; the menu must stay as it was');
  assert.equal(btn.getAttribute('aria-expanded'), 'true', 'aria-expanded must be untouched');
});

test('a non-Escape key never closes the Layouts menu', async () => {
  const { doc, panel } = await freshAppWithOpenLayoutsMenu();
  await doc.dispatchKey('Enter');
  await doc.dispatchKey('a');
  assert.equal(panel.hasAttribute('hidden'), false, 'only Escape closes the menu');
});

test('isOutsideLayoutsMenuClick: a target already disconnected from the document is never an outside click', async () => {
  const app = await freshApp();
  // Reproduces the real bug this order caught: a Layouts row action
  // (Delete, or Load before it hides the menu) can rebuild/hide the
  // panel inside its own click handler before the click finishes
  // bubbling to document, detaching ev.target from the document - a
  // stale `panel.contains(target)` reading false must not be read as
  // "outside".
  const btn = { id: 'the-btn' };
  const panel = { contains: () => false };
  const detachedTarget = { id: 'detached-row-button' };
  assert.equal(
    app.isOutsideLayoutsMenuClick(detachedTarget, panel, btn, false, false, true),
    false,
    'a disconnected target must never count as an outside click',
  );
});

// =========================================================================
// Wave 2, Lane 2 behavior tests (Import, countdown, fallback swap, run view, mock)
// =========================================================================

test('formatResetCountdown: formats future dates correctly (>= 24h, < 24h, zero-padded)', async () => {
  const app = await freshApp();
  const base = new Date('2026-09-06T12:00:00Z');

  // >= 24h: 2 days, 4 hours
  const future2d4h = new Date(base.getTime() + (2 * 24 + 4) * 3600000);
  assert.equal(app.formatResetCountdown(future2d4h.toISOString(), base), 'resets in 2d 04h');

  // < 24h: 2 hours, 5 minutes (zero-padded minutes, not hours, no 0d prefix)
  const future2h5m = new Date(base.getTime() + (2 * 3600 + 5 * 60) * 1000);
  assert.equal(app.formatResetCountdown(future2h5m.toISOString(), base), 'resets in 2h 05m');

  // < 1h: 0 hours, 45 minutes
  const future45m = new Date(base.getTime() + 45 * 60000);
  assert.equal(app.formatResetCountdown(future45m.toISOString(), base), 'resets in 0h 45m');

  // Exactly 24h: 1 day, 0 hours
  const future24h = new Date(base.getTime() + 24 * 3600000);
  assert.equal(app.formatResetCountdown(future24h.toISOString(), base), 'resets in 1d 00h');
});

test('formatResetCountdown: renders nothing extra (empty string) for null, undefined, past, or invalid inputs', async () => {
  // Coordinator ruling (2026-09-06 plan critique, countdown): a past,
  // missing, or invalid resetsAt renders nothing extra - '' - not a
  // placeholder string like "unknown" (that word is reserved for
  // poolBadgeInfo's own top-level "the pool state itself is unknown"
  // case, a different thing from "no countdown to show").
  const app = await freshApp();
  const base = new Date('2026-09-06T12:00:00Z');

  assert.equal(app.formatResetCountdown(null, base), '');
  assert.equal(app.formatResetCountdown(undefined, base), '');
  assert.equal(app.formatResetCountdown('not-a-date', base), '');

  // Past date
  const past = new Date(base.getTime() - 60000);
  assert.equal(app.formatResetCountdown(past.toISOString(), base), '');

  // Exact same time (diffMs <= 0)
  assert.equal(app.formatResetCountdown(base.toISOString(), base), '');
});

test('serverCountdownText: composes resetsFriendly/resetsCountdown the same way rules.js does, null when both absent', async () => {
  const app = await freshApp();
  assert.equal(app.serverCountdownText({ resetsFriendly: 'tomorrow at 9am', resetsCountdown: '14h 05m' }), 'tomorrow at 9am (14h 05m)');
  assert.equal(app.serverCountdownText({ resetsFriendly: 'tomorrow at 9am', resetsCountdown: null }), 'tomorrow at 9am');
  assert.equal(app.serverCountdownText({ resetsFriendly: null, resetsCountdown: '14h 05m' }), '14h 05m');
  assert.equal(app.serverCountdownText({ resetsFriendly: null, resetsCountdown: null }), null);
});

test('poolBadgeInfo: prefers the server resetsFriendly/resetsCountdown text over a client re-derivation', async () => {
  // Coordinator ruling (2026-09-06 plan critique, countdown): the badge
  // shows the server's own resetsFriendly/resetsCountdown text when
  // present, and only re-derives from resetsAt when the server sent
  // neither.
  const app = await freshApp();
  const base = new Date();
  const resetsAt = new Date(base.getTime() + 2 * 3600000 + 5 * 60000).toISOString();

  app.state.status = {
    providers: {
      codex: {
        windows: [{ key: 'primary', utilization: 100, resetsAt, resetsFriendly: 'today at 5pm', resetsCountdown: '2h 05m' }],
      },
    },
  };
  const withServerText = app.poolBadgeInfo('gpt-5.6-luna');
  assert.equal(withServerText.countdown, 'today at 5pm (2h 05m)', 'expected the server text, not a client re-derivation from resetsAt');
});

test('poolBadgeInfo: returns text, countdown, and level based on pool status', async () => {
  const app = await freshApp();
  const base = new Date();
  // +10s slack past the 2h05m mark: poolBadgeInfo's client re-derivation
  // floors to the minute against `new Date()` at call time, not at setup
  // time above, so sitting exactly on a minute boundary would be flaky
  // under real scheduling jitter.
  const resetsAt = new Date(base.getTime() + 2 * 3600000 + 5 * 60000 + 10000).toISOString();

  app.state.status = {
    providers: {
      codex: {
        windows: [{ key: 'primary', utilization: 100, resetsAt }],
      },
    },
  };

  // No server resetsFriendly/resetsCountdown on this window, so
  // poolBadgeInfo falls back to a client re-derivation from resetsAt.
  const badge = app.poolBadgeInfo('gpt-5.6-luna');
  assert.equal(badge.text, '100%');
  assert.equal(badge.level, 'full');
  assert.equal(badge.countdown, 'resets in 2h 05m');

  // Unknown status: text/level read 'unknown'; countdown renders nothing
  // extra ('') since there is no resetsAt at all to report on.
  app.state.status = null;
  const unknownBadge = app.poolBadgeInfo('gpt-5.6-luna');
  assert.equal(unknownBadge.text, 'unknown');
  assert.equal(unknownBadge.countdown, '');
  assert.equal(unknownBadge.level, 'unknown');
});

test('tickCountdownNodes: writes each ref\'s current countdown text by reference, skips nodeless refs, never touches document.activeElement', async () => {
  // Coordinator ruling (2026-09-06 plan critique, countdown): the tick
  // writes textContent into nodes held by reference (no DOM query at
  // all here) and never moves focus - this drives it directly against a
  // stub node list, then asserts document.activeElement is untouched.
  const app = await freshApp();
  const base = new Date();
  // +10s of slack past the 90-minute mark: formatResetCountdown floors to
  // the minute against `new Date()` at call time (not at setup time
  // above), so sitting exactly on a minute boundary makes this flaky
  // under real scheduling jitter - the slack keeps the expected minute
  // stable without weakening what the assertion below actually checks.
  const resetsAt = new Date(base.getTime() + 90 * 60000 + 10000).toISOString();

  app.state.status = {
    providers: {
      codex: {
        windows: [{ key: 'spark', utilization: 15, resetsAt }],
      },
    },
  };

  let updatedText = null;
  const node = {
    set textContent(val) { updatedText = val; },
    get textContent() { return updatedText; },
  };
  const sentinelFocus = { tag: 'sentinel' };
  globalThis.document.activeElement = sentinelFocus;

  const slotsBefore = JSON.stringify(app.state.slots);
  app.tickCountdownNodes([
    { modelId: 'gpt-5.3-codex-spark', node },
    { modelId: 'no-such-model', node: null }, // must not throw
    null, // must not throw
  ]);

  assert.equal(updatedText, 'resets in 1h 30m');
  assert.equal(JSON.stringify(app.state.slots), slotsBefore, 'slots state must remain untouched');
  assert.equal(globalThis.document.activeElement, sentinelFocus, 'a countdown tick must never move focus');
});

test('swapSlotWithFallback: swap is a replace, clears the fallback field, preserves other fields, records 0 overrides', async () => {
  // Coordinator ruling (2026-09-06 plan critique): a fallback swap
  // replaces the slot's model/effort with the fallback's, and CLEARS the
  // fallback field (it does not swap back to the replaced model) - so a
  // fresh warning on the swapped-in model renders as an ordinary warning
  // with only Keep anyway, never a second "Use fallback" button.
  const app = await freshApp();
  const slot = app.state.slots.writer[0];
  assert.ok(slot, 'expected initial writer slot');

  app.assignToSlot(slot.uid, 'gpt-5.6-luna');
  slot.assigned.effort = 'medium';
  slot.assigned.title = 'Special Lane Title';
  slot.assigned.ownedPaths = 'src/test.js';
  slot.assigned.agents = 'Note on agents';
  slot.assigned.fallback = { modelId: 'gemini-3.8-flash', effort: 'high' };

  assert.equal(app.state.overrides.length, 0);

  const swapped = app.swapSlotWithFallback(slot.uid);
  assert.equal(swapped, true);

  // Model and effort take the fallback's values; fallback itself clears.
  assert.equal(slot.assigned.modelId, 'gemini-3.8-flash');
  assert.equal(slot.assigned.effort, 'high');
  assert.equal(slot.assigned.fallback, null, 'expected the fallback field to clear (a swap is a replace, not a round trip)');

  // Other fields preserved
  assert.equal(slot.assigned.title, 'Special Lane Title');
  assert.equal(slot.assigned.ownedPaths, 'src/test.js');
  assert.equal(slot.assigned.agents, 'Note on agents');

  // No overrides recorded
  assert.equal(app.state.overrides.length, 0, 'fallback swap must clear warnings organically without recording an override');
});

test('swapSlotWithFallback: returns false if slot has no fallback or does not exist', async () => {
  const app = await freshApp();
  const slot = app.state.slots.writer[0];
  app.assignToSlot(slot.uid, 'gpt-5.6-luna');
  slot.assigned.fallback = null;

  assert.equal(app.swapSlotWithFallback(slot.uid), false);
  assert.equal(app.swapSlotWithFallback('non-existent-slot-uid'), false);
});

test('keepWarning: the team card Keep anyway button records one override with its teamId, and is idempotent', async () => {
  // Coverage gap closed in the app.js split, Section 6: keepWarning
  // (warnings.js) had no unit test and no journey. Both of its call sites
  // are click handlers, so this drives the real one on a team card: the
  // isOverridden guard, the teamId normalisation and the pushed shape.
  const app = await freshApp();
  const team = app.addTeam('Unstaffed Team');
  const warnings = checkLayout(app.buildLayout(), {});
  const teamWarning = warnings.find((w) => w.teamId === team.id);
  assert.ok(teamWarning, 'expected a warning on a team with no lanes');
  assert.equal(app.state.overrides.length, 0);

  const dom = installTeamRenderDom();
  try {
    // Render the strip, then find the Keep anyway button on this team's card.
    const render = () => app.renderTeamsStrip(app.buildLayout(), checkLayout(app.buildLayout(), {}));
    const keepButton = () => dom.nodes().find((node) => node.getAttribute?.('class')?.includes('lp-warning-badge__keep'));
    const keptLabels = () => dom.nodes().filter((node) => node.getAttribute?.('class')?.includes('lp-warning-badge__kept'));

    render();
    const keep = keepButton();
    assert.ok(keep, 'expected a Keep anyway button on the unstaffed team card');
    assert.equal(keep.textContent, 'Keep anyway');
    assert.equal(keptLabels().length, 0, 'nothing is kept before the click');

    await keep.dispatch('click');

    assert.equal(app.state.overrides.length, 1, 'one click must record exactly one override');
    const override = app.state.overrides[0];
    assert.equal(override.slotUid, `team:${team.id}`);
    assert.equal(override.teamId, team.id, 'a team warning must carry its teamId, not null');
    assert.equal(override.code, teamWarning.code);
    assert.equal(override.message, teamWarning.message);
    assert.match(override.keptAt, /^\d{4}-\d{2}-\d{2}T/, 'keptAt must be an ISO timestamp');

    // The isOverridden guard inside keepWarning: re-rendering now shows
    // "(kept)" and no button, and a second click cannot duplicate the entry.
    render();
    assert.equal(keepButton(), undefined, 'a kept warning must render no Keep anyway button');
    assert.equal(keptLabels().length, 1, 'a kept warning must render the (kept) label');

    await keep.dispatch('click');
    assert.equal(app.state.overrides.length, 1, 'a second keep of the same warning must not duplicate the override');
  } finally {
    dom.restore();
  }
});

test('isBoardNotEmpty: accurately detects filled slots and custom titles', async () => {
  const app = await freshApp();

  // Fresh board with unassigned slots has no filled slots and no custom titles
  app.state.slots = {
    critic: [{ uid: 'c1', role: 'critic', assigned: null, title: 'Attack this plan' }],
    writer: [{ uid: 'w1', role: 'writer', assigned: null }],
    researcher: [],
  };
  assert.equal(app.isBoardNotEmpty(), false);

  // Adding an assigned slot makes it not empty
  app.assignToSlot('w1', 'gpt-5.6-luna');
  assert.equal(app.isBoardNotEmpty(), true);

  // Clearing assignment but leaving a custom title makes it not empty
  app.state.slots.writer[0].assigned = null;
  app.state.slots.writer[0].title = 'Custom Title for Unknown Model';
  assert.equal(app.isBoardNotEmpty(), true);
});

test('stubParsePlanLanes: parses valid plan markdown into lanes, runner, and title', async () => {
  const app = await freshApp();
  const markdown = `# Test Plan

## Lanes

Runner: fresh-chats

### Lane 0: Attack this plan
Setup: Opus 5 \u00b7 high (fallback: Sonnet 5 \u00b7 high) \u00b7 Lane: Claude \u00b7 Review: none
Worktree: none (read-only)
Depends on: none
Agents: none
Hygiene: sweep

### Lane 1: My Writer
Setup: Gemini 3.8 Flash (High) \u00b7 high (fallback: Sonnet 5 \u00b7 high) \u00b7 Lane: Antigravity \u00b7 Review: controller
Worktree: /Users/anthony/Projects/ai-usage-dashboard
Depends on: L0
Agents: none
Hygiene: sweep

\`\`\`allowlist
dashboard/lane-planner/app.js
\`\`\`

### Lane 2: Integration
Setup: Fable 5.1 \u00b7 high \u00b7 Lane: Claude \u00b7 Review: controller + independent
Worktree: shared, single writer
Depends on: L0, L1
Reviewers: independent=Claude/Opus 5 \u00b7 high
Hygiene: sweep
`;

  const parsed = app.stubParsePlanLanes(markdown);
  assert.equal(parsed.title, 'Test Plan');
  assert.equal(parsed.runner, 'fresh-chats');
  assert.equal(parsed.lanes.length, 3);

  const critic = parsed.lanes[0];
  assert.equal(critic.role, 'critic');
  assert.equal(critic.modelId, 'opus-5');

  const writer = parsed.lanes[1];
  assert.equal(writer.role, 'writer');
  assert.equal(writer.modelId, 'gemini-3.8-flash');
  assert.deepEqual(writer.ownedPaths, ['dashboard/lane-planner/app.js']);

  const integration = parsed.lanes[2];
  assert.equal(integration.role, 'integration');
  assert.equal(integration.modelId, 'fable-5-1');
  assert.deepEqual(integration.completionReviewer, { modelId: 'opus-5', effort: 'high' });
});

test('stubParsePlanLanes: flags unknown models as warnings with modelId null', async () => {
  const app = await freshApp();
  const markdown = `## Lanes

### Lane 1: Future Model Lane
Setup: NonExistentModelX \u00b7 high \u00b7 Lane: Codex \u00b7 Review: none
Worktree: none
Depends on: none
`;

  const parsed = app.stubParsePlanLanes(markdown);
  assert.equal(parsed.lanes.length, 1);
  const lane = parsed.lanes[0];
  assert.equal(lane.modelId, null);
  assert.equal(lane.title, 'Future Model Lane');
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /Unknown model "NonExistentModelX"/);
});

test('loadPlanIntoBoard: loads parsed lanes into board and keeps title for unknown model', async () => {
  const app = await freshApp();

  const parsed = {
    title: 'Loaded Plan',
    runner: 'fresh-chats',
    lanes: [
      {
        id: 'L0',
        role: 'critic',
        title: 'Attack this plan',
        modelId: 'opus-5',
        effort: 'high',
      },
      {
        id: 'L1',
        role: 'writer',
        title: 'Unknown Model Writer Lane',
        modelId: null,
        effort: 'high',
        ownedPaths: ['file.js'],
      },
      {
        id: 'L2',
        role: 'integration',
        title: 'Integration',
        modelId: 'fable-5-1',
        completionReviewer: { modelId: 'opus-5', effort: 'high' },
        hygiene: 'sweep',
      },
    ],
  };

  app.loadPlanIntoBoard(parsed);

  assert.equal(app.state.title, 'Loaded Plan');
  assert.equal(app.state.runner, 'fresh-chats');
  assert.equal(app.state.coordinatorModelId, 'fable-5-1');
  assert.deepEqual(app.state.integration.completionReviewer, { modelId: 'opus-5', effort: 'high' });

  // Critic slot is filled
  assert.equal(app.state.slots.critic.length, 1);
  assert.equal(app.state.slots.critic[0].assigned.modelId, 'opus-5');

  // Writer slot is created empty, but title is preserved so user can drag a model onto it
  assert.equal(app.state.slots.writer.length, 1);
  const emptySlot = app.state.slots.writer[0];
  assert.equal(emptySlot.assigned, null);
  assert.equal(emptySlot.title, 'Unknown Model Writer Lane');
  // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
  // an unresolved lane's slot carries `unresolved: true`, distinguishing
  // it from an ordinary blank slot (see renderSlot's note and
  // buildLanesForUpdateMode's carry-through).
  assert.equal(emptySlot.unresolved, true);

  // Assigning a model to the empty slot preserves the kept title and
  // clears the unresolved flag - a real model landed on it.
  app.assignToSlot(emptySlot.uid, 'gpt-5.6-luna');
  assert.equal(emptySlot.assigned.modelId, 'gpt-5.6-luna');
  assert.equal(emptySlot.assigned.title, 'Unknown Model Writer Lane');
  assert.equal(emptySlot.unresolved, false);
});

test('loadPlanIntoBoard: imports the plan id from the existing plan path it was loaded from (finding H-A)', async () => {
  // Completion review finding H-A, 2026-09-06: loadPlanIntoBoard never
  // touched state.planId at all, so it stayed at whatever untouched
  // default the session started with; buildLayout then sent that wrong
  // id to the server as the layout's own planId, which rewrote every
  // lane's Worktree line to a run tree that does not exist. Importing
  // the id from the file's own "PLAN-<id>.md" name and marking it
  // edited (so a later title edit never silently overwrites it again)
  // fixes that.
  const app = await freshApp();
  app.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md';
  app.loadPlanIntoBoard({ title: 'Lane Planner', lanes: [] });
  assert.equal(app.state.planId, 'lane-planner-wave2');
  assert.equal(app.state.planIdEdited, true);
});

test('loadPlanIntoBoard: leaves state.planId untouched when there is no existing plan path to import from', async () => {
  const app = await freshApp();
  const before = app.state.planId;
  const beforeEdited = app.state.planIdEdited;
  app.loadPlanIntoBoard({ title: 'Lane Planner', lanes: [] });
  assert.equal(app.state.planId, before);
  assert.equal(app.state.planIdEdited, beforeEdited);
});

test('buildLayout (update mode): an unresolved import slot still gets a lane entry with a null modelId and unresolved: true', async () => {
  // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
  // buildLayout in update mode carries an unresolved slot forward with
  // unresolved: true and a null modelId so the server preserves that
  // lane's block in the file instead of silently deleting it. New-plan
  // mode has no existing file to preserve, so it never does this (an
  // unresolved slot there simply contributes no lane, same as any other
  // blank slot).
  const app = await freshApp();
  const parsed = {
    title: 'Update Test',
    lanes: [
      { id: 'L0', role: 'writer', title: 'Recognized Writer', modelId: 'gpt-5.6-luna', effort: 'high' },
      { id: 'L1', role: 'writer', title: 'Future Model Lane', modelId: null },
    ],
  };
  app.loadPlanIntoBoard(parsed);

  app.state.mode = 'new';
  const newLayout = app.buildLayout();
  assert.equal(
    newLayout.lanes.some((l) => l.title === 'Future Model Lane'),
    false,
    'new-plan mode must never write out a lane for an unresolved slot',
  );

  app.state.mode = 'update';
  app.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-update-test.md';
  app.state.existingPlanLanes = [];
  const updateLayout = app.buildLayout();
  const unresolvedLane = updateLayout.lanes.find((l) => l.title === 'Future Model Lane');
  assert.ok(unresolvedLane, 'expected update mode to carry the unresolved slot forward as a lane entry');
  assert.equal(unresolvedLane.modelId, null);
  assert.equal(unresolvedLane.unresolved, true);
  assert.equal(unresolvedLane.role, 'writer');

  // The recognized lane next to it still writes out normally.
  const recognizedLane = updateLayout.lanes.find((l) => l.title === 'Recognized Writer');
  assert.ok(recognizedLane);
  assert.equal(recognizedLane.modelId, 'gpt-5.6-luna');
  assert.equal(recognizedLane.unresolved, undefined);
});

// =========================================================================
// Wave 2 round 3 completion review finding H1: the round 2 fix
// (layoutFromParsedPlan's own worktree/reviewTier/runtime/hygiene/
// modelText/reviewersLine/runtimeRows carry-through, verified against the
// real fixtures in tests/lane-planner-generator.test.js) lived only in
// generator.js. app.js's own board never called it: loadPlanIntoBoard
// parsed a plan with parsePlanLanes and dropped those fields into slots
// that carried no room for them, and buildLanesForUpdateMode posted lanes
// with none of them either, so importing a real plan through the live
// page and writing it back rewrote every lane's setup block from scratch.
// These tests exercise the page's own loadPlanIntoBoard/buildLayout path
// end to end (not generator.js's layoutFromParsedPlan directly, which
// wave 2's own tests already cover) against the same real wave2-plan.md
// fixture, feeding the lanes it produces to renderLanesPatch exactly as
// the Preview/Write flow does.
// =========================================================================

function lanesSectionOf(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^## Lanes\s*$/.test(line));
  assert.notStrictEqual(start, -1, 'expected a "## Lanes" heading in the fixture');
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** Loads `fixtureName` into a fresh app's board exactly as the real "Load
 * this plan into the board" journey does (parse, stash existingPlanLanes
 * for update-mode id matching, loadPlanIntoBoard with the raw text so
 * M1's plan id extraction also runs, then switch to update mode), and
 * returns the fixture's own text alongside the loaded app. */
async function loadFixtureIntoFreshApp(fixtureName) {
  const fixturePath = path.join(FIXTURES_DIR, fixtureName);
  const originalText = fs.readFileSync(fixturePath, 'utf8');
  const app = await freshApp();
  const parsed = app.parsePlanLanes(originalText);
  assert.deepEqual(parsed.warnings, [], `expected no parse warnings for ${fixtureName}`);
  app.state.existingPlanPath = `/Users/anthony/Projects/docs/PLAN-${fixtureName.replace(/-plan\.md$/, '')}.md`;
  app.state.existingPlanLanes = parsed.lanes.map((l) => ({ id: l.id, title: l.title }));
  app.loadPlanIntoBoard(parsed, originalText);
  app.state.mode = 'update';
  app.state.targetDocsDir = '/Users/anthony/Projects/docs';
  return { app, originalText };
}

/** Same journey as loadFixtureIntoFreshApp, but for markdown text built
 * in memory (a freshly generated plan, or a fixture rewritten with a
 * different Reviewers line) instead of a fixture file on disk. `planId`
 * is only used to build a plausible existingPlanPath. */
async function loadTextIntoFreshApp(planText, planId) {
  const app = await freshApp();
  const parsed = app.parsePlanLanes(planText);
  assert.deepEqual(parsed.warnings, [], 'expected no parse warnings for the generated plan text');
  app.state.existingPlanPath = `/Users/anthony/Projects/docs/PLAN-${planId}.md`;
  app.state.existingPlanLanes = parsed.lanes.map((l) => ({ id: l.id, title: l.title }));
  app.loadPlanIntoBoard(parsed, planText);
  app.state.mode = 'update';
  app.state.targetDocsDir = '/Users/anthony/Projects/docs';
  return app;
}

test('finding H1: importing the real wave 2 plan through the page\'s own loadPlanIntoBoard/buildLanesForUpdateMode patches back with zero changed lines in the Lanes section', async () => {
  const { app, originalText } = await loadFixtureIntoFreshApp('wave2-plan.md');

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText, report } = renderLanesPatch(originalText, layout);

  assert.strictEqual(
    lanesSectionOf(patchedText),
    lanesSectionOf(originalText),
    'expected zero changed lines in the Lanes section on an unedited page round trip',
  );
  assert.deepStrictEqual(report.flaggedMissing, []);
  assert.deepStrictEqual(report.appended, []);
  assert.deepStrictEqual(report.unresolved, []);
});

test('finding H1: importing the real lane planner follow-ups plan through the page\'s own board also patches back with zero changed lines in the Lanes section', async () => {
  const { app, originalText } = await loadFixtureIntoFreshApp('followups-plan.md');

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText, report } = renderLanesPatch(originalText, layout);

  assert.strictEqual(
    lanesSectionOf(patchedText),
    lanesSectionOf(originalText),
    'expected zero changed lines in the Lanes section on an unedited page round trip',
  );
  assert.deepStrictEqual(report.flaggedMissing, []);
  assert.deepStrictEqual(report.appended, []);
  assert.deepStrictEqual(report.unresolved, []);
});

test('finding H1: editing one imported lane\'s effort on the board changes only that lane\'s Setup line and its own runtime row; every other line in the Lanes section, including every other lane, stays byte identical', async () => {
  const { app, originalText } = await loadFixtureIntoFreshApp('wave2-plan.md');

  // Lane 1 ("Plan parser"): Setup: Gemini 3.8 Flash (High) · high
  // (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller.
  const targetSlot = app.state.slots.writer.find((s) => s.assigned && s.assigned.title === 'Plan parser');
  assert.ok(targetSlot, 'expected to find the imported "Plan parser" writer slot');
  assert.equal(targetSlot.assigned.modelId, 'gemini-3.8-flash');
  assert.equal(targetSlot.assigned.effort, 'high');
  targetSlot.assigned.effort = 'medium';

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText } = renderLanesPatch(originalText, layout);

  const originalLines = lanesSectionOf(originalText).split('\n');
  const patchedLines = lanesSectionOf(patchedText).split('\n');
  assert.equal(patchedLines.length, originalLines.length, 'an effort edit must not add or remove any line');

  const changedIndexes = [];
  for (let i = 0; i < originalLines.length; i++) {
    if (originalLines[i] !== patchedLines[i]) changedIndexes.push(i);
  }
  assert.ok(changedIndexes.length > 0, 'expected at least the Setup line to change');
  for (const i of changedIndexes) {
    assert.match(
      originalLines[i],
      /^(Setup:|  Antigravity:)/,
      `expected only Lane 1's Setup line or its own Antigravity runtime row to change, but this line did: ${JSON.stringify(originalLines[i])}`,
    );
  }
  const patchedSetupLine = patchedLines.find((l) => l.startsWith('Setup: Gemini 3.8 Flash'));
  assert.ok(patchedSetupLine, 'expected Lane 1\'s Setup line to still name Gemini 3.8 Flash');
  assert.match(patchedSetupLine, /medium/, 'expected the edited effort to reach the patched Setup line');
  // Lane 1's own fallback, unaffected by the effort edit, still survives.
  assert.match(patchedSetupLine, /fallback: Sonnet 5 · high/);
});

test('round 4 finding H1: changing an imported writer lane\'s reviewer effort updates only that lane\'s Reviewers line, not its stale verbatim text; an untouched lane\'s Reviewers line stays byte identical', async () => {
  // Round 4 completion review finding H1: attachOptionalFields used to
  // copy an imported lane's verbatim reviewTier/reviewersLine
  // unconditionally, gated on nothing at all - so changing Lane 2's
  // reviewer from Opus 5 · high to Opus 5 · medium on the board left
  // Preview showing zero hunks and the written file still reading
  // "high". Lane 2 ("Page import, countdown, swap") is exactly that
  // fixture case: Reviewers: controller=Claude/Sonnet 5 · high
  // read-only on landing; independent=Claude/Opus 5 · high at Lane 6.
  const { app, originalText } = await loadFixtureIntoFreshApp('wave2-plan.md');

  const targetSlot = app.state.slots.writer.find((s) => s.assigned && s.assigned.title === 'Page import, countdown, swap');
  assert.ok(targetSlot, 'expected to find the imported "Page import, countdown, swap" writer slot');
  assert.ok(targetSlot.assigned.reviewer, 'expected the slot to carry an imported independent reviewer');
  assert.equal(targetSlot.assigned.reviewer.modelId, 'opus-5');
  assert.equal(targetSlot.assigned.reviewer.effort, 'high');
  targetSlot.assigned.reviewer.effort = 'medium';

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText } = renderLanesPatch(originalText, layout);

  const originalLines = lanesSectionOf(originalText).split('\n');
  const patchedLines = lanesSectionOf(patchedText).split('\n');
  assert.equal(patchedLines.length, originalLines.length, 'a reviewer effort edit must not add or remove any line');

  const changedIndexes = [];
  for (let i = 0; i < originalLines.length; i++) {
    if (originalLines[i] !== patchedLines[i]) changedIndexes.push(i);
  }
  assert.ok(changedIndexes.length > 0, 'expected at least the Reviewers line to change');
  for (const i of changedIndexes) {
    assert.match(
      originalLines[i],
      /^Reviewers:/,
      `expected only Lane 2's Reviewers line to change, but this line did: ${JSON.stringify(originalLines[i])}`,
    );
  }

  const patchedReviewersLine = patchedLines[changedIndexes[0]];
  assert.match(
    patchedReviewersLine,
    /independent=Claude\/Opus 5 · medium/,
    `expected the patched Reviewers line to name the new effort: ${JSON.stringify(patchedReviewersLine)}`,
  );
  assert.doesNotMatch(
    patchedReviewersLine,
    /independent=Claude\/Opus 5 · high/,
    'expected the stale "high" text to be gone from the patched Reviewers line',
  );
  // Round 5 finding H-B: the controller segment (Decision 2 locked, hand
  // written "Claude/Sonnet 5 · high read-only on landing") must survive
  // byte identical - a reviewer effort edit only ever recomputes the
  // independent half.
  assert.ok(
    patchedReviewersLine.startsWith('Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent='),
    `expected Lane 2's controller segment to stay byte identical: ${JSON.stringify(patchedReviewersLine)}`,
  );

  // Second assertion: an untouched lane's Reviewers line (Lane 1, "Plan
  // parser", whose independent reviewer was never edited) stays byte
  // identical at its own line index, even though its raw text happens
  // to read exactly like Lane 2's original line (both cite Opus 5 ·
  // high at Lane 6) - found by anchoring on Lane 1's own "### Lane 1:"
  // header and checked by index, not just by content, so this cannot
  // pass merely because the same string still appears somewhere else in
  // the file (e.g. Lane 2's own, now-changed, line).
  const lane1HeaderIndex = originalLines.findIndex((l) => /^### Lane 1:/.test(l));
  assert.notEqual(lane1HeaderIndex, -1, 'expected to find the "### Lane 1:" header in the fixture');
  const lane1ReviewersIndex = originalLines.findIndex((l, i) => i > lane1HeaderIndex && l.startsWith('Reviewers:'));
  assert.notEqual(lane1ReviewersIndex, -1, 'expected to find Lane 1\'s own Reviewers line in the fixture');
  assert.match(originalLines[lane1ReviewersIndex], /read-only on landing; independent=Claude\/Opus 5 · high at Lane 6$/);
  assert.ok(
    !changedIndexes.includes(lane1ReviewersIndex),
    'expected Lane 1\'s Reviewers line index to be untouched by Lane 2\'s reviewer edit',
  );
  assert.equal(
    patchedLines[lane1ReviewersIndex],
    originalLines[lane1ReviewersIndex],
    'expected Lane 1\'s Reviewers line to survive byte identical when only Lane 2\'s reviewer changed',
  );
});

test('round 5 finding H-B: editing an imported lane\'s reviewer effort when the file said independent=none never invents an independent reviewer, and keeps the authored controller text', async () => {
  // Round 5 completion review finding H-B: Lane 4 ("Coordinator
  // scripts")'s fixture line is "Reviewers: controller=Claude/Sonnet 5 ·
  // high read-only on landing; independent=none" under "Review:
  // controller". The board still gives this writer slot a reviewer
  // control (Sonnet 5 · high, the same default DEFAULTS.reviewer
  // substitutes whenever a file names no independent reviewer - see
  // loadPlanIntoBoard), but the plan never agreed to an independent
  // reviewer for this lane. Editing that slot's effort must not rewrite
  // "independent=none" into a real reviewer, and must not touch the
  // authored controller text either.
  const { app, originalText } = await loadFixtureIntoFreshApp('wave2-plan.md');

  const targetSlot = app.state.slots.writer.find((s) => s.assigned && s.assigned.title === 'Coordinator scripts');
  assert.ok(targetSlot, 'expected to find the imported "Coordinator scripts" writer slot');
  assert.ok(targetSlot.assigned.reviewer, 'expected the slot to still carry a reviewer control (the DEFAULTS substitution)');
  assert.equal(targetSlot.assigned.reviewer.modelId, 'opus-5-5');
  assert.equal(targetSlot.assigned.reviewer.effort, 'high');
  targetSlot.assigned.reviewer.effort = 'max';

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText } = renderLanesPatch(originalText, layout);

  const originalLines = lanesSectionOf(originalText).split('\n');
  const patchedLines = lanesSectionOf(patchedText).split('\n');
  assert.equal(patchedLines.length, originalLines.length, 'an effort edit must not add or remove any line');

  const lane4HeaderIndex = originalLines.findIndex((l) => /^### Lane 4:/.test(l));
  assert.notEqual(lane4HeaderIndex, -1, 'expected to find the "### Lane 4:" header in the fixture');
  const lane4SetupIndex = originalLines.findIndex((l, i) => i > lane4HeaderIndex && l.startsWith('Setup:'));
  const lane4ReviewersIndex = originalLines.findIndex((l, i) => i > lane4HeaderIndex && l.startsWith('Reviewers:'));
  assert.notEqual(lane4ReviewersIndex, -1, 'expected to find Lane 4\'s own Reviewers line in the fixture');
  assert.equal(
    originalLines[lane4ReviewersIndex],
    'Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=none',
    'expected Lane 4\'s fixture Reviewers line to match what this test assumes',
  );

  // No line at all may name an invented independent reviewer, and Lane
  // 4's own Setup line (Review: controller) and Reviewers line must
  // both stay exactly as authored: no line changed at all for this
  // lane, since the reviewer slot's effort has nothing of the file's to
  // update.
  assert.equal(
    patchedLines[lane4SetupIndex],
    originalLines[lane4SetupIndex],
    'expected Lane 4\'s Setup line (Review: controller) to be unaffected by the reviewer effort edit',
  );
  assert.equal(
    patchedLines[lane4ReviewersIndex],
    originalLines[lane4ReviewersIndex],
    'expected Lane 4\'s Reviewers line to stay byte identical: no independent reviewer may be invented',
  );
  for (let i = 0; i < originalLines.length; i++) {
    assert.equal(
      patchedLines[i],
      originalLines[i],
      `expected zero changed lines from this edit, but line ${i} differs: ${JSON.stringify(originalLines[i])} -> ${JSON.stringify(patchedLines[i])}`,
    );
  }
});

test('round 6 finding H1: editing the integration lane\'s completion reviewer effort updates only the controller half of its Reviewers line, keeping the independent half (a separately authored Codex reviewer) byte identical', async () => {
  // Round 6 completion review finding H1: Lane 6 ("Integration")'s
  // fixture line is "Reviewers: controller=Claude/Opus 5 · high
  // completion review with the material definition; independent=Codex/
  // gpt-5.6-terra · high read-only if codex primary is below 100
  // percent". parsePlanLanes reads the completion reviewer back out of
  // the *controller* half (it carries the "completion review" wording),
  // so editing it on the board must recompute the controller half, not
  // the independent half - the independent half names a wholly separate
  // Codex reviewer that must survive untouched.
  const { app, originalText } = await loadFixtureIntoFreshApp('wave2-plan.md');

  assert.equal(app.state.integration.completionReviewer.modelId, 'opus-5');
  assert.equal(app.state.integration.completionReviewer.effort, 'high');
  app.state.integration.completionReviewer.effort = 'max';

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText } = renderLanesPatch(originalText, layout);

  const originalLines = lanesSectionOf(originalText).split('\n');
  const patchedLines = lanesSectionOf(patchedText).split('\n');
  assert.equal(patchedLines.length, originalLines.length, 'a reviewer effort edit must not add or remove any line');

  const lane6HeaderIndex = originalLines.findIndex((l) => /^### Lane 6:/.test(l));
  assert.notEqual(lane6HeaderIndex, -1, 'expected to find the "### Lane 6:" header in the fixture');
  const lane6ReviewersIndex = originalLines.findIndex((l, i) => i > lane6HeaderIndex && l.startsWith('Reviewers:'));
  assert.notEqual(lane6ReviewersIndex, -1, 'expected to find Lane 6\'s own Reviewers line in the fixture');
  assert.equal(
    originalLines[lane6ReviewersIndex],
    'Reviewers: controller=Claude/Opus 5 · high completion review with the material definition; independent=Codex/gpt-5.6-terra · high read-only if codex primary is below 100 percent',
    'expected Lane 6\'s fixture Reviewers line to match what this test assumes',
  );

  const changedIndexes = [];
  for (let i = 0; i < originalLines.length; i++) {
    if (originalLines[i] !== patchedLines[i]) changedIndexes.push(i);
  }
  assert.deepEqual(changedIndexes, [lane6ReviewersIndex], 'expected only Lane 6\'s Reviewers line to change');

  const patchedReviewersLine = patchedLines[lane6ReviewersIndex];
  assert.equal(
    patchedReviewersLine,
    'Reviewers: controller=Claude/Opus 5 · max completion review with the material definition; independent=Codex/gpt-5.6-terra · high read-only if codex primary is below 100 percent',
    `expected only the controller half's effort to change, independent half byte identical: ${JSON.stringify(patchedReviewersLine)}`,
  );

  // The independent half - a separately authored Codex reviewer - must
  // survive byte identical: still "Codex/gpt-5.6-terra", never rewritten
  // into the edited completion reviewer or into a hardcoded "Claude/".
  assert.match(
    patchedReviewersLine,
    /; independent=Codex\/gpt-5\.6-terra · high read-only if codex primary is below 100 percent$/,
  );
});

test('round 7 finding H1: on a freshly generated-then-reimported plan, the integration lane\'s completion reviewer lives in the independent half, so editing it updates the independent half and leaves the coordinator\'s controller-half sentence byte identical', async () => {
  // Round 7 completion review finding H1: renderNewPlan/controllerLineFor
  // put the coordinator's generic "reads the diff on landing" sentence in
  // the controller half of a freshly generated integration lane's
  // Reviewers line - no "completion review" wording anywhere in it - and
  // independentLineFor puts the completion reviewer in the independent
  // half instead. The round 6 fix always took the controller branch for
  // the integration lane regardless, destroying this sentence and never
  // touching the half that actually held the completion reviewer.
  const generatorApp = await freshApp();
  generatorApp.loadPreset(PRESETS[0]);
  const generatedText = renderNewPlan(generatorApp.toApiLayout(generatorApp.buildLayout()));

  const lines = lanesSectionOf(generatedText).split('\n');
  const integrationHeaderIndex = lines.findIndex((l) => /^### Lane \S+: Integration$/.test(l));
  assert.notEqual(integrationHeaderIndex, -1, 'expected an "### Lane N: Integration" header in the generated plan');
  const reviewersIndex = lines.findIndex((l, i) => i > integrationHeaderIndex && l.startsWith('Reviewers:'));
  assert.notEqual(reviewersIndex, -1, 'expected the Integration lane\'s own Reviewers line');
  assert.equal(
    lines[reviewersIndex],
    'Reviewers: controller=Claude/Opus 5.5 reads the diff on landing; independent=Claude/Opus 5.5 · high',
    'expected the freshly generated Integration lane\'s Reviewers line to match what this test assumes',
  );

  const app = await loadTextIntoFreshApp(generatedText, 'generated-wave2-shape');
  assert.equal(app.state.integration.completionReviewer.modelId, 'opus-5-5');
  assert.equal(app.state.integration.completionReviewer.effort, 'high');
  app.state.integration.completionReviewer.effort = 'max';

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText } = renderLanesPatch(generatedText, layout);
  const patchedLines = lanesSectionOf(patchedText).split('\n');
  assert.equal(patchedLines.length, lines.length, 'a reviewer effort edit must not add or remove any line');

  const patchedReviewersLine = patchedLines[reviewersIndex];
  const marker = '; independent=';
  const controllerSegment = patchedReviewersLine.slice('Reviewers: '.length, patchedReviewersLine.indexOf(marker));
  const independentSegment = patchedReviewersLine.slice(patchedReviewersLine.indexOf(marker) + marker.length);

  assert.equal(
    controllerSegment,
    'controller=Claude/Opus 5.5 reads the diff on landing',
    `expected the coordinator's controller-half sentence to survive byte identical: ${JSON.stringify(controllerSegment)}`,
  );
  assert.equal(
    independentSegment,
    'Claude/Opus 5.5 · max',
    `expected the independent half - where the completion reviewer actually lives here - to carry the edit: ${JSON.stringify(independentSegment)}`,
  );
});

test('round 7 finding H1: on a Reviewers line reading "controller=none; independent=<reviewer>", editing the integration lane\'s completion reviewer updates the independent half and leaves "controller=none" untouched', async () => {
  const fixturePath = path.join(FIXTURES_DIR, 'wave2-plan.md');
  const originalWave2Text = fs.readFileSync(fixturePath, 'utf8');
  const oldLane6Line =
    'Reviewers: controller=Claude/Opus 5 · high completion review with the material definition; independent=Codex/gpt-5.6-terra · high read-only if codex primary is below 100 percent';
  const newLane6Line = 'Reviewers: controller=none; independent=Claude/Opus 5 · high';
  assert.ok(
    originalWave2Text.includes(oldLane6Line),
    'expected to find Lane 6\'s known Reviewers line in the fixture to rewrite',
  );
  const rewrittenText = originalWave2Text.replace(oldLane6Line, newLane6Line);

  const app = await loadTextIntoFreshApp(rewrittenText, 'lane6-controller-none-shape');
  assert.equal(app.state.integration.completionReviewer.modelId, 'opus-5');
  assert.equal(app.state.integration.completionReviewer.effort, 'high');
  app.state.integration.completionReviewer.effort = 'max';

  const layout = app.toApiLayout(app.buildLayout());
  const { text: patchedText } = renderLanesPatch(rewrittenText, layout);

  const originalLines = lanesSectionOf(rewrittenText).split('\n');
  const patchedLines = lanesSectionOf(patchedText).split('\n');
  assert.equal(patchedLines.length, originalLines.length, 'a reviewer effort edit must not add or remove any line');

  const lane6HeaderIndex = originalLines.findIndex((l) => /^### Lane 6:/.test(l));
  assert.notEqual(lane6HeaderIndex, -1, 'expected to find the "### Lane 6:" header in the rewritten fixture');
  const lane6ReviewersIndex = originalLines.findIndex((l, i) => i > lane6HeaderIndex && l.startsWith('Reviewers:'));
  assert.equal(originalLines[lane6ReviewersIndex], newLane6Line);

  const changedIndexes = [];
  for (let i = 0; i < originalLines.length; i++) {
    if (originalLines[i] !== patchedLines[i]) changedIndexes.push(i);
  }
  assert.deepEqual(changedIndexes, [lane6ReviewersIndex], 'expected only Lane 6\'s Reviewers line to change');

  assert.equal(
    patchedLines[lane6ReviewersIndex],
    'Reviewers: controller=none; independent=Claude/Opus 5 · max',
    `expected "controller=none" to survive untouched and only the independent half to change: ${JSON.stringify(patchedLines[lane6ReviewersIndex])}`,
  );
});

test('round 7 finding H1 (second symptom): a writer lane whose controller half happens to say "completion review" but whose real reviewer is the independent one still gets its edit applied to the independent half, not dropped', async () => {
  // Round 7 completion review finding H1, second symptom: the round 6
  // fix's defensive `|| /completion review/i.test(controllerSegment)`
  // fallback made ANY writer lane whose controller text contained those
  // words take the controller branch, where `lane.completionReviewer` is
  // always undefined for a writer lane, so controllerSegmentWithReviewer
  // returned the segment unchanged and the whole edit was dropped with
  // zero hunks. The fix requires the lane to actually be the integration
  // lane before ever taking that branch.
  //
  // Round 8 finding H1 (fix 3): this used to hand-build the parsed lane
  // object directly, which skipped parsePlanLanes entirely and so never
  // actually exercised the real bug in it (the old parser's own
  // controllerCarriesCompletionReview if/else nulled out this writer
  // lane's reviewer before the object ever reached this test). Running
  // real plan markdown through parsePlanLanes here means this test would
  // have caught that.
  const markdown = [
    '# Some plan',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 2: Docs cleanup',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: own, single writer',
    'Depends on: none',
    'Reviewers: controller=Claude/Fable 5.1 completion review notes filed separately; independent=Claude/Sonnet 5 · high at Lane 2',
    'Hygiene: none',
    '',
    '```allowlist',
    'docs/',
    '```',
    '',
    'Work order:',
    '1. Clean up the docs.',
    '',
  ].join('\n');

  const app = await freshApp();
  const parsed = app.parsePlanLanes(markdown);
  const parsedLane = parsed.lanes.find((l) => l.id === 'L2');
  assert.ok(parsedLane, 'expected parsePlanLanes to find Lane 2');
  assert.equal(parsedLane.role, 'writer');
  assert.deepStrictEqual(parsedLane.reviewer, { modelId: 'sonnet-5', effort: 'high' });
  assert.equal(parsedLane.completionReviewer, null);

  app.state.existingPlanLanes = [{ id: parsedLane.id, title: parsedLane.title }];
  app.loadPlanIntoBoard(parsed, markdown);
  app.state.mode = 'update';
  app.state.targetDocsDir = '/Users/anthony/Projects/docs';

  const slot = app.state.slots.writer.find((s) => s.assigned && s.assigned.title === 'Docs cleanup');
  assert.ok(slot, 'expected to find the imported "Docs cleanup" writer slot');
  assert.equal(slot.assigned.reviewer.modelId, 'sonnet-5');
  assert.equal(slot.assigned.reviewer.effort, 'high');
  slot.assigned.reviewer.effort = 'max';

  const layout = app.buildLayout();
  const lane = layout.lanes.find((l) => l.title === 'Docs cleanup');
  assert.ok(lane, 'expected the built layout to carry the "Docs cleanup" lane');

  assert.equal(
    lane.reviewersLine,
    'controller=Claude/Fable 5.1 completion review notes filed separately; independent=Claude/Sonnet 5 · max',
    `expected the controller half to survive verbatim and only the independent half to carry the edit: ${JSON.stringify(lane.reviewersLine)}`,
  );
});

const ROUND8_UNRESOLVABLE_CONTROLLER_TEXTS = [
  'Anthony reads the completion review himself',
  'a fresh Claude/Opus 5 · high chat does the completion review',
  'Claude / Opus 5 · high completion review, same person as controller',
];

for (const ctrlText of ROUND8_UNRESOLVABLE_CONTROLLER_TEXTS) {
  test(`round 8 finding H1: importing an integration lane whose controller text "${ctrlText}" does not resolve marks the board's completion reviewer not editable, and an effort edit never reaches the Reviewers line`, async () => {
    const markdown = [
      '# H1 Board Test',
      '',
      '## Lanes',
      '',
      'Runner: coordinator',
      '',
      '### Lane 6: Integration',
      '',
      'Setup: Fable 5.1 · high · Lane: Claude · Review: controller + independent',
      'Worktree: shared, single writer (dashboard main)',
      'Depends on: none',
      `Reviewers: controller=${ctrlText}; independent=Codex/gpt-5.6-terra · high read-only if codex primary is below 100 percent`,
      'Hygiene: Haiku 4.5 · low sweep before the completion review',
      '',
    ].join('\n');

    const app = await freshApp();
    const parsed = app.parsePlanLanes(markdown);
    assert.strictEqual(parsed.warnings.length, 1, `expected exactly one parse warning: ${JSON.stringify(parsed.warnings)}`);

    app.state.existingPlanLanes = parsed.lanes.map((l) => ({ id: l.id, title: l.title }));
    app.loadPlanIntoBoard(parsed, markdown);
    app.state.mode = 'update';
    app.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-h1-board-test.md';
    app.state.targetDocsDir = '/Users/anthony/Projects/docs';

    // Round 8 finding H1: the board must show this as read only rather
    // than substituting its own default reviewer.
    assert.strictEqual(app.state.integration.completionReviewerUnresolved, true);
    assert.strictEqual(app.state.integration.completionReviewerRawText, ctrlText);
    assert.notStrictEqual(
      app.state.integration.completionReviewer.modelId,
      undefined,
      'completionReviewer keeps its own prior value (the module default); it must never be read as the real reviewer while unresolved'
    );

    // Simulate a stray edit reaching state.integration.completionReviewer
    // directly - the board itself renders no drop target or effort
    // select for it while completionReviewerUnresolved is true (see
    // renderIntegrationColumn), so this proves the guard is structural
    // (mergedReviewersLine's own hard backstop), not merely the absence
    // of a control.
    app.state.integration.completionReviewer.effort = 'max';
    app.state.integration.completionReviewer.modelId = 'sonnet-5';

    const layout = app.toApiLayout(app.buildLayout());
    const { text: patchedText } = renderLanesPatch(markdown, layout);
    // Only the Reviewers line is asserted byte identical here (not the
    // whole Lanes section): this minimal fixture has no Agents line or
    // runtime rows of its own, so those are freshly generated on patch
    // regardless of this fix, same as any other lane missing them - the
    // behavior under test is specifically that the effort edit above
    // never reaches either half of the Reviewers line.
    const originalReviewersLine = markdown.split('\n').find((l) => l.startsWith('Reviewers:'));
    const patchedReviewersLine = lanesSectionOf(patchedText).split('\n').find((l) => l.startsWith('Reviewers:'));
    assert.strictEqual(
      patchedReviewersLine,
      originalReviewersLine,
      'expected the Reviewers line to stay byte identical: no default reviewer was ever written into either half'
    );
  });
}

test('finding M1: loadPlanIntoBoard imports the plan id the file\'s own docs/runs reference names, not the id its filename would suggest', async () => {
  // Round 3 completion review finding M1: PLAN-lane-planner-wave2.md's
  // own filename suggests plan id "lane-planner-wave2", but its real
  // record tree (named in every lane's own "Read first" line and the
  // Kickoff section) is "2026-09-06-lane-planner-wave2" - a different
  // id, since the run tree is stamped with the date the plan was written.
  // Writing to the filename-derived id would show a Write dialog pointed
  // at a record tree that does not exist and create a second, empty one.
  const wave2Text = fs.readFileSync(path.join(FIXTURES_DIR, 'wave2-plan.md'), 'utf8');
  const app1 = await freshApp();
  app1.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md';
  app1.loadPlanIntoBoard(app1.parsePlanLanes(wave2Text), wave2Text);
  assert.equal(app1.state.planId, '2026-09-06-lane-planner-wave2');
  assert.equal(app1.state.planIdEdited, true);

  // followups-plan.md states its id outright ("Defaulted and immaterial:
  // plan id 2026-09-06-lane-planner-followups"), which must win the same
  // way.
  const followupsText = fs.readFileSync(path.join(FIXTURES_DIR, 'followups-plan.md'), 'utf8');
  const app2 = await freshApp();
  app2.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-lane-planner-followups.md';
  app2.loadPlanIntoBoard(app2.parsePlanLanes(followupsText), followupsText);
  assert.equal(app2.state.planId, '2026-09-06-lane-planner-followups');
  assert.equal(app2.state.planIdEdited, true);
});

test('finding M1 follow-up: prose containing the words "plan id" never supplies the id; the most cited run tree does', async () => {
  // Live check after 88dbc08: the real wave 2 plan's Build log contains
  // "the imported plan id comes from the file name (M1)", and the first
  // extraction matched the word "comes" as the plan id, pointing the
  // write dialog at docs/runs/comes. Only a line anchored "Plan id:" or
  // "Record tree:" field may win outright; otherwise the run tree the
  // plan cites most often is its own, even when it also cites another
  // plan's tree for a ruling.
  const text = [
    '# Some plan',
    '',
    'The imported plan id comes from the file name, which was wrong.',
    'Ruling: /Users/anthony/Projects/docs/runs/2026-09-06-other-plan/decisions/x.md',
    '- Read first: /Users/anthony/Projects/docs/runs/2026-09-06-this-plan/INDEX.md',
    '- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-this-plan/lanes/L0.md',
    '- Orders: /Users/anthony/Projects/docs/runs/2026-09-06-this-plan/orders/L1.md',
    '',
  ].join('\n');
  const app = await freshApp();
  app.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-some-plan.md';
  app.loadPlanIntoBoard({ title: 'Some plan', lanes: [] }, text);
  assert.equal(app.state.planId, '2026-09-06-this-plan');

  // A line anchored field wins over citation counts.
  const withField = 'Plan id: 2026-09-06-named-plan\n' + text;
  const app2 = await freshApp();
  app2.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-some-plan.md';
  app2.loadPlanIntoBoard({ title: 'Some plan', lanes: [] }, withField);
  assert.equal(app2.state.planId, '2026-09-06-named-plan');

  // The live wave 2 plan text itself (with the prose sentence) resolves to
  // its real tree.
  const livePlan = '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md';
  if (fs.existsSync(livePlan)) {
    const liveText = fs.readFileSync(livePlan, 'utf8');
    const app3 = await freshApp();
    app3.state.existingPlanPath = livePlan;
    app3.loadPlanIntoBoard(app3.parsePlanLanes(liveText), liveText);
    assert.equal(app3.state.planId, '2026-09-06-lane-planner-wave2');
  }
});

test('finding M1: loadPlanIntoBoard still falls back to the filename-derived plan id when no planText is passed (back compatible with the existing H-A behavior)', async () => {
  const app = await freshApp();
  app.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md';
  app.loadPlanIntoBoard({ title: 'Lane Planner', lanes: [] });
  assert.equal(app.state.planId, 'lane-planner-wave2');
  assert.equal(app.state.planIdEdited, true);
});

test('renderSlot source carries a visible "model not recognized" note for an unresolved slot', () => {
  // DOM-only rendering (renderSlot appends into a document.createElement
  // stub that does not capture children - see installMinimalDom's
  // comment above), so this is a source check like the other
  // DOM-dependent tests in this file, not a rendered-output assertion.
  const { js } = readAll();
  assert.match(js, /slot\.unresolved/, 'expected renderSlot to check the slot\'s unresolved flag');
  assert.match(js, /Model not recognized/i, 'expected a visible "model not recognized" note in renderSlot');
});

test('the Write dialog requires the overwrite acknowledgement checkbox before Confirm when the loaded plan carries parse warnings', () => {
  // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
  // same single overwrite checkbox as an existing-file overwrite (see
  // updateConfirmAvailability), now also required whenever the most
  // recently loaded plan's import still carries parse warnings.
  const { js } = readAll();
  assert.match(js, /importWarnings/, 'expected app.js to track the loaded plan\'s import warnings on state.writeDialog');
  assert.match(
    js,
    /overwriteAckRequired\s*=\s*state\.writeDialog\.previewExists\s*\n?\s*\|\|\s*\(state\.writeDialog\.importWarnings/,
    'expected updateConfirmAvailability to require the overwrite ack when import warnings are present, same as an existing-file overwrite',
  );
  assert.match(
    js,
    /importWarnings\.length/,
    'expected showPreview to show the overwrite panel for import warnings even without an existing-file conflict',
  );
});

test('mockPlan: returns plan matching settled interface shape', async () => {
  const app = await freshApp();
  const plan = app.mockPlan('/Users/anthony/Projects/docs/PLAN-sample.md');
  assert.equal(plan.path, '/Users/anthony/Projects/docs/PLAN-sample.md');
  assert.ok(typeof plan.text === 'string' && plan.text.includes('# Lane Planner'));
  assert.ok(typeof plan.sha256 === 'string' && plan.sha256.length > 0);
});

test('mockRun: returns run status object with lanes, logs, and board link', async () => {
  const app = await freshApp();
  const run = app.mockRun('/Users/anthony/Projects/docs/runs/2026-09-06-sample');
  assert.equal(run.runTreePath, '/Users/anthony/Projects/docs/runs/2026-09-06-sample');
  assert.ok(Array.isArray(run.lanes) && run.lanes.length >= 3);
  assert.ok(Array.isArray(run.logs) && run.logs.length >= 1);
  assert.equal(run.board, '/board/lane-planner.html');
});

test('mountRunView and fetchJson are callable and exportable', async () => {
  const app = await freshApp();
  assert.equal(typeof app.mountRunView, 'function');
  assert.equal(typeof app.fetchJson, 'function');

  // The real run-view module refuses a missing container with a clear
  // error (fail fast rather than mounting nowhere); the page only ever
  // calls it with the #run-view section.
  assert.throws(() => app.mountRunView(null), /container element is required/);
});

test('runViewFetchJson unwraps the page envelope into the run view fetcher contract', async () => {
  // run-view.js expects fetchJson(url) to resolve with the JSON body and to
  // reject on a non-2xx response. The page's fetchJson returns an envelope,
  // so boot() must hand the run view this adapter (walkthrough finding,
  // 2026-09-07: the envelope made every run tree render as "No lanes found").
  const app = await freshApp();
  assert.equal(typeof app.runViewFetchJson, 'function');
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ lanes: [{ id: 'L1' }], logs: [] }) });
    const body = await app.runViewFetchJson('/api/lane-planner/run?path=x');
    assert.deepEqual(body, { lanes: [{ id: 'L1' }], logs: [] });

    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({ error: 'run tree has no lanes directory' }) });
    await assert.rejects(() => app.runViewFetchJson('/api/lane-planner/run?path=x'), /run tree has no lanes directory/);

    globalThis.fetch = async () => { throw new Error('boom'); };
    await assert.rejects(() => app.runViewFetchJson('/api/lane-planner/run?path=x'), /network error/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('computeDefaultRunTreePath: <targetDocsDir>/runs/<planId> when both are present, else null', async () => {
  // Coordinator ruling (2026-09-06 plan critique, run view mount
  // contract): mountRunView(container, { fetchJson, defaultRunTreePath })
  // where defaultRunTreePath is <targetDocsDir>/runs/<planId> when the
  // page has both, else null (see boot()'s call site).
  const app = await freshApp();
  assert.equal(
    app.computeDefaultRunTreePath('/Users/anthony/Projects/docs', '2026-09-06-lane-planner'),
    '/Users/anthony/Projects/docs/runs/2026-09-06-lane-planner',
  );
  assert.equal(app.computeDefaultRunTreePath('', '2026-09-06-lane-planner'), null);
  assert.equal(app.computeDefaultRunTreePath('/Users/anthony/Projects/docs', ''), null);
  assert.equal(app.computeDefaultRunTreePath(null, null), null);
});

test('boot wires mountRunView with fetchJson and a computeDefaultRunTreePath-derived defaultRunTreePath', () => {
  // DOM-only (boot()'s own #run-view lookup returns null under
  // installMinimalDom, so this is a source check like the other
  // DOM-dependent tests in this file).
  const { js } = readAll();
  assert.match(
    js,
    /mountRunView\(runViewContainer,\s*\{\s*fetchJson:\s*runViewFetchJson,\s*defaultRunTreePath\s*\}\)/,
    'expected boot() to call mountRunView with { fetchJson: runViewFetchJson, defaultRunTreePath }',
  );
  assert.match(
    js,
    /computeDefaultRunTreePath\(state\.targetDocsDir,\s*state\.planId\)/,
    'expected boot() to derive defaultRunTreePath from computeDefaultRunTreePath(state.targetDocsDir, state.planId)',
  );
});
// --- 2026-09-06 completion review round 2 corrections --------------------

test('the mobile @media (max-width: 640px) block keeps the Layouts panel inside the viewport (left 0, no min-width)', () => {
  const { css } = readAll();
  const mediaMatch = css.match(/@media \(max-width: 640px\) \{([\s\S]*?)\n\}/);
  assert.ok(mediaMatch, 'expected an @media (max-width: 640px) block in style.css');
  const mediaBody = mediaMatch[1];
  const panelMatch = mediaBody.match(/\.lp-layouts-menu__panel\s*\{([\s\S]*?)\}/);
  assert.ok(panelMatch, 'expected a .lp-layouts-menu__panel rule inside the mobile media block');
  const panelBody = panelMatch[1];
  assert.match(panelBody, /left:\s*0/, 'expected left: 0 so the panel anchors to the viewport, not off it');
  assert.match(panelBody, /right:\s*auto/, 'expected right: auto to cancel the base rule\'s right: 0');
  assert.match(panelBody, /min-width:\s*0/, 'expected min-width: 0 to cancel the base rule\'s 220px min-width');
  assert.match(panelBody, /max-width:\s*calc\(100vw/, 'expected a max-width capped to the viewport width');
});

test('the write result box has its own labeled ordersSkipped list, separate from the warnings list', () => {
  const { html } = readAll();
  assert.match(
    html,
    /Orders left untouched \(marker line removed\)/,
    'expected the exact label for the ordersSkipped list'
  );
  assert.match(html, /id="write-result-orders-skipped"/, 'expected a container element for the ordersSkipped box');
  assert.match(html, /id="write-result-orders-skipped-list"/, 'expected a list element for the ordersSkipped entries');
});

test('the confirmBtn write handler renders ordersSkipped into its own list element', () => {
  const { js } = readAll();
  assert.match(
    js,
    /write-result-orders-skipped-list/,
    'expected the write handler to reference the ordersSkipped list element by id'
  );
  assert.match(
    js,
    /data\.ordersSkipped/,
    'expected the write handler to read ordersSkipped off the write response'
  );
});

test('writeStatusFor: plain success when there is no script failure, no warnings, and nothing skipped', async () => {
  const app = await freshApp();
  assert.deepEqual(app.writeStatusFor({ scriptExitCode: 0, scriptWarnings: [], ordersSkipped: [] }), {
    text: 'Written.',
    tone: 'ok',
  });
  // Same outcome with the fields entirely absent, not just empty arrays.
  assert.deepEqual(app.writeStatusFor({ scriptExitCode: 0 }), { text: 'Written.', tone: 'ok' });
});

test('writeStatusFor: a script failure outranks warnings and ordersSkipped, and names the exit code', async () => {
  const app = await freshApp();
  const result = app.writeStatusFor({ scriptExitCode: 1, scriptWarnings: ['a warning'], ordersSkipped: ['orders/L0.md'] });
  assert.equal(result.tone, 'error');
  assert.match(result.text, /record tree script failed \(exit 1\)/);
  // A missing scriptExitCode counts as failure too (undefined !== 0).
  const missing = app.writeStatusFor({});
  assert.equal(missing.tone, 'error');
  assert.match(missing.text, /exit unknown/);
});

test('writeStatusFor: a non-empty ordersSkipped alone (no scriptWarnings) is surfaced as "Written, with warnings."', async () => {
  const app = await freshApp();
  const result = app.writeStatusFor({ scriptExitCode: 0, scriptWarnings: [], ordersSkipped: ['orders/L0.md'] });
  assert.deepEqual(result, { text: 'Written, with warnings. Review them below.', tone: 'error' });
});

test('the write result box lists files that could not be saved, from writeFailures', () => {
  const { html, js } = readAll();
  assert.match(html, /id="write-result-failures"[^>]*hidden/, 'hidden until something fails');
  assert.match(html, /id="write-result-failures-list"/);
  assert.match(js, /data\.writeFailures/, 'the write handler reads writeFailures off the response');
});

test('writeStatusFor: writeFailures outrank warnings and name the count, a script failure outranks them', async () => {
  const app = await freshApp();
  const one = app.writeStatusFor({ scriptExitCode: 0, scriptWarnings: ['w'], writeFailures: [{ path: 'a.md', error: 'EACCES' }] });
  assert.deepEqual(one, { text: 'The plan file was written, but 1 other file could not be saved. Review the list below.', tone: 'error' });
  const two = app.writeStatusFor({ scriptExitCode: 0, writeFailures: [{ path: 'a', error: 'E' }, { path: 'b', error: 'E' }] });
  assert.match(two.text, /2 other files could not be saved/);
  const script = app.writeStatusFor({ scriptExitCode: 1, writeFailures: [{ path: 'a', error: 'E' }] });
  assert.match(script.text, /record tree script failed/);
  assert.deepEqual(app.writeStatusFor({ scriptExitCode: 0, writeFailures: [] }), { text: 'Written.', tone: 'ok' });
});

test('writeStatusFor: a non-empty scriptWarnings alone (no ordersSkipped) is still surfaced as "Written, with warnings."', async () => {
  const app = await freshApp();
  const result = app.writeStatusFor({ scriptExitCode: 0, scriptWarnings: ['INDEX.md was not updated'], ordersSkipped: [] });
  assert.deepEqual(result, { text: 'Written, with warnings. Review them below.', tone: 'error' });
});

// ---------------------------------------------------------------------
// Finding 3 (2026-09-06 completion review): the write journey must not
// drop keyboard focus to <body> when the write completes and disables
// Confirm, and its status line must be announced to a screen reader.
// ---------------------------------------------------------------------

test('index.html gives #write-status-line role="status" so its updates are announced (polite live region)', () => {
  const { html } = readAll();
  const match = html.match(/<[^>]*id="write-status-line"[^>]*>/);
  assert.ok(match, 'expected an element with id="write-status-line" in index.html');
  assert.match(match[0], /role="status"/, 'expected #write-status-line to carry role="status"');
});

/** A fake DOM element good enough to drive the write dialog's confirmBtn
 * click handler end to end: attribute storage, event listener storage a
 * test can await directly (real click() events are fire-and-forget, and
 * the handler is async), and a focus()/blur() pair that updates the shared
 * fake document's activeElement, exactly like a real element leaving focus
 * when it is disabled. */
function makeFakeElement(id, doc) {
  const attrs = new Map();
  const listeners = new Map();
  const elObj = {
    id,
    value: '',
    checked: false,
    textContent: '',
    innerHTML: '',
    hidden: false,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    children: [],
    setAttribute(name, val) { attrs.set(name, String(val)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    hasAttribute(name) { return attrs.has(name); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    appendChild(child) { elObj.children.push(child); return child; },
    removeChild(child) { elObj.children = elObj.children.filter((c) => c !== child); },
    remove() {},
    focus() { doc.activeElement = elObj; },
    blur() { if (doc.activeElement === elObj) doc.activeElement = doc.body; },
    // <dialog>'s own two methods; a no-op is enough since this stub never
    // renders anything, but the write dialog's openBtn/closeBtn handlers
    // call them directly (round 5 finding H-A tests reopen the dialog).
    showModal() {},
    close() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    async dispatch(type, ev) {
      const fns = listeners.get(type) || new Set();
      for (const fn of fns) await fn(ev || { target: elObj });
    },
  };
  return elObj;
}

/** Installs a DOM rich enough for the write dialog's Confirm flow: real
 * fake elements (see makeFakeElement) for the ids initWriteDialog reads,
 * null (matching installMinimalDom) for everything else, so every other
 * subsystem boot() touches (renderAll, the run-view mount, the Layouts
 * menu) takes its existing "container missing, no-op" path instead of
 * doing real rendering work this test does not need. Also installs a
 * fetch stub since this is the one test file in this suite that drives
 * the write journey past a real (stubbed) network response. */
function installWriteFlowDom() {
  const registry = new Map();
  const WRITE_DIALOG_IDS = new Set([
    'write-dialog', 'open-write-dialog-btn', 'close-write-dialog-btn', 'write-preview-btn',
    'write-confirm-btn', 'target-dir-select', 'existing-plan-field', 'existing-plan-select',
    'write-status-line', 'write-preview-pre', 'write-report', 'write-result',
    'write-result-plan-path', 'copy-plan-path-btn', 'write-overwrite-warning',
    'write-overwrite-warning-text', 'write-overwrite-ack', 'existing-plan-zero-lanes-warning',
    'load-plan-to-board-btn', 'load-plan-warnings', 'load-plan-warnings-list',
    'write-title-differs-warning', 'write-title-differs-warning-text', 'write-title-differs-ack',
    'write-target-paths-line', 'write-teams-prose-warning', 'write-teams-prose-warning-list',
  ]);
  const doc = {
    activeElement: null,
    documentElement: { setAttribute() {}, removeAttribute() {} },
    getElementById(id) {
      if (!WRITE_DIALOG_IDS.has(id)) return null;
      if (!registry.has(id)) registry.set(id, makeFakeElement(id, doc));
      return registry.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => makeFakeElement('created', doc),
    createTextNode: () => ({}),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  doc.body = makeFakeElement('body', doc);
  doc.activeElement = doc.body;
  globalThis.document = doc;
  globalThis.window = { location: { search: '', origin: 'http://127.0.0.1' } };
  globalThis.localStorage = {
    _data: new Map(),
    getItem(k) { return this._data.has(k) ? this._data.get(k) : null; },
    setItem(k, v) { this._data.set(k, String(v)); },
    removeItem(k) { this._data.delete(k); },
  };
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/lane-planner/write')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          written: ['/a/PLAN.md'],
          scriptExitCode: 0,
          scriptOutput: '',
          scriptWarnings: [],
          ordersSkipped: [],
          planPath: '/a/PLAN.md',
        }),
      };
    }
    throw new Error('network disabled in this test');
  };
  return doc;
}

test('after a write completes in the test DOM, focus never drops to <body> and the status line stays announceable', async () => {
  const doc = installWriteFlowDom();
  const app = await import(`${pathToFileURL(APP_JS_PATH).href}?t=${Date.now()}-${Math.random()}`);
  app.loadPreset(PRESETS[0]);

  const confirmBtn = doc.getElementById('write-confirm-btn');
  const statusLine = doc.getElementById('write-status-line');
  statusLine.setAttribute('role', 'status');

  // Simulate the real sequence: the user clicks Confirm, which focuses it.
  confirmBtn.focus();
  assert.equal(doc.activeElement, confirmBtn, 'expected focus() on the fake element to be reflected on document.activeElement');

  await confirmBtn.dispatch('click');

  assert.notEqual(doc.activeElement, doc.body, 'focus must not have dropped to <body> when Confirm was disabled after the write');
  assert.ok(doc.activeElement, 'document.activeElement must not be null/undefined after the write completes');
  assert.equal(statusLine.getAttribute('role'), 'status', 'expected the status line to keep role="status"');
  assert.equal(statusLine.textContent, 'Written.', 'expected the status line to announce the write outcome');
  assert.ok(confirmBtn.hasAttribute('disabled'), 'expected Confirm to end up disabled once the write completes');
});

// =========================================================================
// Round 5 finding H-A: refreshPlans (initWriteDialog) used to reassign
// state.existingPlanPath = plans[0].path unconditionally on every refresh,
// so reopening the Write dialog (Update lanes, a plan already picked and
// loaded onto the board) silently snapped the picker back to the target
// folder's first plan while the board and record-tree text behind the
// dialog still reflected the plan actually loaded. These tests drive the
// real open-write-dialog-btn/target-dir-select handlers against a fetch
// stub serving /api/lane-planner/targets and /api/lane-planner/plans, the
// same installWriteFlowDom harness the write-flow test above uses.
// =========================================================================

/** Same fake DOM as installWriteFlowDom, but with a fetch stub that also
 * answers /api/lane-planner/targets and /api/lane-planner/plans from a
 * caller supplied `plansByDir` map, so refreshPlans (only reachable
 * through the real openBtn/targetSelect handlers, since it is not
 * exported) can be driven end to end. */
function installPlansFlowDom(plansByDir) {
  const doc = installWriteFlowDom();
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/lane-planner/targets')) {
      return { ok: true, status: 200, json: async () => ({ dirs: Object.keys(plansByDir) }) };
    }
    if (u.includes('/api/lane-planner/plans')) {
      const dir = new URL(u, 'http://127.0.0.1').searchParams.get('dir');
      return { ok: true, status: 200, json: async () => ({ plans: plansByDir[dir] || [] }) };
    }
    throw new Error(`unexpected fetch in installPlansFlowDom: ${u}`);
  };
  return doc;
}

test('round 5 finding H-A: reopening the Write dialog keeps a still-present existingPlanPath selected, in both state and the select element', async () => {
  const plansByDir = {
    '/Users/anthony/Projects/docs': [
      { path: '/Users/anthony/Projects/docs/PLAN-claude-codex-orchestrator.md', lanes: [{}] },
      { path: '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md', lanes: [{}, {}] },
    ],
  };
  const doc = installPlansFlowDom(plansByDir);
  const app = await import(`${pathToFileURL(APP_JS_PATH).href}?t=${Date.now()}-${Math.random()}`);
  app.state.mode = 'update';

  const targetSelect = doc.getElementById('target-dir-select');
  targetSelect.value = '/Users/anthony/Projects/docs';
  const existingSelect = doc.getElementById('existing-plan-select');
  const openBtn = doc.getElementById('open-write-dialog-btn');

  // First open: nothing selected yet, so refreshPlans defaults to the
  // folder's first plan.
  await openBtn.dispatch('click');
  assert.equal(app.state.existingPlanPath, '/Users/anthony/Projects/docs/PLAN-claude-codex-orchestrator.md');

  // Simulate picking the wave 2 plan from the picker and loading it
  // (the real "Load this plan into the board" journey sets exactly this
  // state field; see existingSelect's own change handler).
  app.state.existingPlanPath = '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md';
  existingSelect.value = app.state.existingPlanPath;

  // Close, then reopen the dialog: refreshPlans runs again via openBtn.
  await openBtn.dispatch('click');
  assert.equal(
    app.state.existingPlanPath,
    '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md',
    'expected the still-present selection to survive a dialog reopen instead of snapping back to plans[0]',
  );
  assert.equal(
    existingSelect.value,
    '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md',
    'expected the select element\'s own value to reflect the kept selection',
  );

  // A second reopen keeps it stable too (not just a one-time survivor).
  await openBtn.dispatch('click');
  assert.equal(app.state.existingPlanPath, '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md');
  assert.equal(existingSelect.value, '/Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md');
});

test('round 5 finding H-A: switching to a target folder where the current plan path is absent falls back to that folder\'s first plan', async () => {
  const plansByDir = {
    '/docs/one': [
      { path: '/docs/one/PLAN-wave2.md', lanes: [{}] },
    ],
    '/docs/two': [
      { path: '/docs/two/PLAN-other.md', lanes: [{}] },
      { path: '/docs/two/PLAN-second.md', lanes: [{}] },
    ],
  };
  const doc = installPlansFlowDom(plansByDir);
  const app = await import(`${pathToFileURL(APP_JS_PATH).href}?t=${Date.now()}-${Math.random()}`);
  app.state.mode = 'update';
  app.state.targetDocsDir = '/docs/one';
  app.state.existingPlanPath = '/docs/one/PLAN-wave2.md';

  const targetSelect = doc.getElementById('target-dir-select');
  const existingSelect = doc.getElementById('existing-plan-select');
  targetSelect.value = '/docs/two';
  await targetSelect.dispatch('change');

  assert.equal(
    app.state.existingPlanPath,
    '/docs/two/PLAN-other.md',
    'expected a fall back to the new folder\'s first plan since the old path is not in it',
  );
  assert.equal(existingSelect.value, '/docs/two/PLAN-other.md');
});

// --- Wave 3 Lane 3: Page wiring, teams strip, view toggle ----------------

test('index.html links /lane-planner/team-chart.css and defines view toggle, teams strip, and team chart container', () => {
  const { html } = readAll();
  assert.match(html, /<link[^>]+href="\/lane-planner\/team-chart\.css"[^>]*>/, 'expected root-absolute link to team-chart.css');
  assert.match(html, /class="[^"]*view-toggle[^"]*"/, 'expected .view-toggle in header');
  assert.match(html, /id="view-toggle-board"/, 'expected #view-toggle-board button');
  assert.match(html, /id="view-toggle-chart"/, 'expected #view-toggle-chart button');
  assert.match(html, /id="team-chart-container"[^>]*hidden/, 'expected #team-chart-container with hidden attribute');
  assert.match(html, /id="team-chart-container"[^>]*role="region"[^>]*aria-label="Team chart"/, 'expected the chart container region label');
  assert.match(html, /id="teams-strip"/, 'expected #teams-strip section');
  assert.match(html, /id="teams-strip"[^>]*role="region"[^>]*aria-label="Teams"/, 'expected the Teams strip region label');
  assert.match(html, /id="add-team-btn"/, 'expected #add-team-btn button');
  assert.match(html, /id="teams-list"/, 'expected #teams-list container');
});

test('style.css defines .view-toggle, .lp-teams-strip, and 32px touch targets for header controls', () => {
  const { css } = readAll();
  assert.match(css, /\.view-toggle\s*\{/, 'expected .view-toggle styling');
  assert.match(css, /\.lp-teams-strip\s*\{/, 'expected .lp-teams-strip styling');
  assert.match(css, /\.lp-team-card\s*\{/, 'expected .lp-team-card styling');
  assert.match(css, /#layouts-menu-btn,\s*#open-write-dialog-btn,\s*#copy-kickoff-btn,\s*#run-tree-path-input,\s*#run-view-refresh-btn\s*\{[\s\S]*?min-height:\s*32px;/, 'expected 32px min-height rule for 5 controls');
  const mobileBlock = css.match(/@media \(max-width: 640px\)[\s\S]*?\n\}/);
  assert.ok(mobileBlock, 'expected @media (max-width: 640px) block');
  assert.match(mobileBlock[0], /min-height:\s*32px;/, 'expected 32px min-height rule inside 640px mobile block');
});

test('VIEW_KEY and view toggle behavior: applyView toggles DOM visibility and persists to localStorage', async () => {
  const app = await freshApp();
  assert.equal(app.VIEW_KEY, 'ai-usage-dashboard:lane-planner-view');

  const boardEl = {
    attrs: new Set(),
    setAttribute(k) { this.attrs.add(k); },
    removeAttribute(k) { this.attrs.delete(k); },
    hasAttribute(k) { return this.attrs.has(k); },
  };
  const chartEl = {
    attrs: new Set(['hidden']),
    setAttribute(k) { this.attrs.add(k); },
    removeAttribute(k) { this.attrs.delete(k); },
    hasAttribute(k) { return this.attrs.has(k); },
  };
  const boardBtn = {
    classes: new Set(['is-active']),
    attrs: new Map([['aria-pressed', 'true']]),
    classList: {
      toggle(c, force) { if (force) boardBtn.classes.add(c); else boardBtn.classes.delete(c); },
      contains(c) { return boardBtn.classes.has(c); },
    },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k); },
  };
  const chartBtn = {
    classes: new Set(),
    attrs: new Map([['aria-pressed', 'false']]),
    classList: {
      toggle(c, force) { if (force) chartBtn.classes.add(c); else chartBtn.classes.delete(c); },
      contains(c) { return chartBtn.classes.has(c); },
    },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k); },
  };

  const oldGet = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => {
    if (id === 'lane-board') return boardEl;
    if (id === 'team-chart-container') return chartEl;
    if (id === 'view-toggle-board') return boardBtn;
    if (id === 'view-toggle-chart') return chartBtn;
    return null;
  };

  try {
    app.applyView('chart');
    assert.equal(globalThis.localStorage.getItem(app.VIEW_KEY), 'chart');
    assert.ok(boardEl.hasAttribute('hidden'), 'board must be hidden in chart view');
    assert.ok(!chartEl.hasAttribute('hidden'), 'chart must be shown in chart view');
    assert.equal(chartBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(boardBtn.getAttribute('aria-pressed'), 'false');

    app.applyView('board');
    assert.equal(globalThis.localStorage.getItem(app.VIEW_KEY), 'board');
    assert.ok(!boardEl.hasAttribute('hidden'), 'board must be shown in board view');
    assert.ok(chartEl.hasAttribute('hidden'), 'chart must be hidden in board view');
    assert.equal(boardBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(chartBtn.getAttribute('aria-pressed'), 'false');
  } finally {
    globalThis.document.getElementById = oldGet;
  }
});

test('applyView shows the chart ancestor before measuring the chart container', async () => {
  const app = await freshApp();
  const makeButton = () => ({
    classList: { toggle() {} },
    setAttribute() {},
  });
  const makeVisibilityElement = (hidden = false) => {
    const attrs = new Set(hidden ? ['hidden'] : []);
    return {
      setAttribute(name) { attrs.add(name); },
      removeAttribute(name) { attrs.delete(name); },
      hasAttribute(name) { return attrs.has(name); },
    };
  };
  const chartView = makeVisibilityElement(true);
  const chart = makeVisibilityElement(true);
  chart.getBoundingClientRect = () => ({
    width: chartView.hasAttribute('hidden') || chart.hasAttribute('hidden') ? 0 : 343,
  });
  const elements = new Map([
    ['view-toggle-board', makeButton()],
    ['view-toggle-chart', makeButton()],
    ['lane-board', makeVisibilityElement()],
    ['team-chart-container', chart],
    ['team-chart-view', chartView],
  ]);
  const oldGetElementById = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => elements.get(id) || null;
  let observedAtUpdate;
  app.setChartInstanceForTests({
    update() {
      observedAtUpdate = {
        ancestorHidden: chartView.hasAttribute('hidden'),
        containerWidth: chart.getBoundingClientRect().width,
      };
    },
  });

  try {
    app.applyView('board');
    app.applyView('chart');
    assert.deepEqual(observedAtUpdate, { ancestorHidden: false, containerWidth: 343 });
  } finally {
    globalThis.document.getElementById = oldGetElementById;
  }
});

test('makeTeam fallback matches catalog makeTeam for missing and null review values', async () => {
  const app = await freshApp();
  const partials = [
    { id: 'build', name: 'Build', mandate: 'ship', members: ['L0'] },
    { id: 'build', name: 'Build', mandate: 'ship', members: ['L0'], review: null },
  ];
  for (const partial of partials) {
    assert.deepEqual(app.makeTeamFallback(partial), makeTeam(partial));
  }
  assert.deepEqual(app.makeTeamFallback(partials[0]).review, { modelId: 'opus-5-5', effort: 'high' });
  assert.equal(app.makeTeamFallback(partials[1]).review, null);
});

test('teams strip renders cards with all Settled interface fields', async () => {
  const app = await freshApp();
  const createdElements = [];
  const oldCreateElement = globalThis.document.createElement;
  globalThis.document.createElement = (tag) => {
    const el = oldCreateElement(tag);
    el.tagName = tag.toUpperCase();
    createdElements.push(el);
    return el;
  };
  const teamsList = {
    innerHTML: '',
    children: [],
    appendChild(c) { this.children.push(c); return c; },
  };
  const oldGet = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => {
    if (id === 'teams-list') return teamsList;
    return null;
  };

  try {
    const layout = app.buildLayout();
    app.renderTeamsStrip(layout, []);
    assert.ok(teamsList.children.length >= 1, 'expected team cards to be rendered in #teams-list');
  } finally {
    globalThis.document.createElement = oldCreateElement;
    globalThis.document.getElementById = oldGet;
  }
});

test('addTeam creates a unique team id and appends to state.teams', async () => {
  const app = await freshApp();
  const beforeCount = app.state.teams.length;
  const team = app.addTeam('Backend');
  assert.equal(app.state.teams.length, beforeCount + 1);
  assert.equal(team.name, 'Backend');
  assert.ok(team.id.startsWith('team-'));
  assert.ok(Array.isArray(team.members));
  assert.equal(team.loop.maxRounds, 3);
});

test('deleteTeam moves assigned lanes to first remaining team and disables delete at 1 team', async () => {
  const app = await freshApp();
  if (app.state.teams.length < 2) {
    app.addTeam('Extra team');
  }
  assert.ok(app.state.teams.length >= 2);
  const teamA = app.state.teams[0];
  const teamB = app.state.teams[1];

  app.state.slots.critic[0].teamId = teamB.id;
  const ok = app.deleteTeam(teamB.id);
  assert.equal(ok, true, 'expected deleteTeam to succeed with multiple teams');
  assert.equal(app.state.slots.critic[0].teamId, teamA.id, 'expected slot to move to first remaining team');

  while (app.state.teams.length > 1) {
    app.deleteTeam(app.state.teams[app.state.teams.length - 1].id);
  }
  assert.equal(app.state.teams.length, 1);
  const deleteLast = app.deleteTeam(app.state.teams[0].id);
  assert.equal(deleteLast, false, 'expected deleteTeam to refuse when only 1 team remains');
  assert.equal(app.state.teams.length, 1);
});

test('buildLayout guarantees schemaVersion 2, teams with members, and every lane has a valid teamId', async () => {
  const app = await freshApp();
  const layout = app.buildLayout();
  assert.equal(layout.schemaVersion, 2);
  assert.ok(Array.isArray(layout.teams) && layout.teams.length >= 1);
  const teamIds = new Set(layout.teams.map((t) => t.id));
  for (const lane of layout.lanes) {
    assert.ok(lane.teamId, `lane ${lane.id} must have a teamId`);
    assert.ok(teamIds.has(lane.teamId), `lane ${lane.id} teamId ${lane.teamId} must match an existing team`);
  }
});

test('team warnings write into buildLayout().overrides with teamId', async () => {
  const app = await freshApp();
  const teamId = app.state.teams[0].id;
  app.state.overrides.push({
    slotUid: `team:${teamId}`,
    teamId,
    code: 'team-empty',
    message: 'Team has no lane members.',
    keptAt: new Date().toISOString(),
  });
  const layout = app.buildLayout();
  const teamOverride = layout.overrides.find((o) => o.teamId === teamId && o.code === 'team-empty');
  assert.ok(teamOverride, 'expected team override with teamId in buildLayout().overrides');
  assert.equal(teamOverride.code, 'team-empty');
});

test('kept team warnings serialize both slotId and teamId in buildLayout overrides', async () => {
  const app = await freshApp();
  const teamId = app.state.teams[0].id;
  app.state.overrides.push({
    slotUid: `team:${teamId}`,
    teamId,
    code: 'team-empty',
    message: 'Team has no lane members.',
    keptAt: '2026-09-07T00:00:00Z',
  });

  const teamOverride = app.buildLayout().overrides.find((o) => o.teamId === teamId);
  assert.ok(teamOverride, 'expected a team override in the built layout');
  assert.equal(teamOverride.slotId, `team:${teamId}`);
  assert.equal(teamOverride.teamId, teamId);
});

test('switching from Board to Chart updates the chart after its width changes', async () => {
  const app = await freshApp();
  let width = 900;
  const attributes = new Map();
  const classes = new Set();
  const makeElement = () => ({
    classList: {
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    removeAttribute(name) { attributes.delete(name); },
    hasAttribute(name) { return attributes.has(name); },
    getBoundingClientRect() { return { width }; },
  });
  const board = makeElement();
  const chart = makeElement();
  const chartView = makeElement();
  const boardButton = makeElement();
  const chartButton = makeElement();
  const elements = new Map([
    ['view-toggle-board', boardButton],
    ['view-toggle-chart', chartButton],
    ['lane-board', board],
    ['team-chart-container', chart],
    ['team-chart-view', chartView],
  ]);
  const oldGetElementById = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => elements.get(id) || null;
  let updateCalls = 0;
  app.setChartInstanceForTests({
    update() {
      updateCalls += 1;
      if (width < 700) chart.classList.add('lp-team-chart--stacked');
      else chart.classList.remove('lp-team-chart--stacked');
    },
  });

  try {
    app.applyView('board');
    width = 375;
    app.applyView('chart');
    assert.equal(updateCalls, 1);
    assert.equal(chart.hasAttribute('hidden'), false);
    assert.equal(chart.classList.contains('lp-team-chart--stacked'), true);
  } finally {
    globalThis.document.getElementById = oldGetElementById;
  }
});

test('carried wave 2 fix (a): loadPlanIntoBoard updates run-tree-path-input and run view instance path', async () => {
  const app = await freshApp();
  const pathInput = { value: '' };
  const oldGet = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => {
    if (id === 'run-tree-path-input') return pathInput;
    return null;
  };

  try {
    app.state.targetDocsDir = '/Users/anthony/Projects/docs';
    const parsed = {
      title: 'Imported Plan',
      lanes: [
        { role: 'critic', title: 'Attack', modelId: 'opus-5' },
        { role: 'integration', title: 'Integration', modelId: 'fable-5-1' },
      ],
    };
    const markdown = '# Imported Plan\n\nPlan id: 2026-09-07-wave3-test\n';
    app.loadPlanIntoBoard(parsed, markdown);
    assert.equal(pathInput.value, '/Users/anthony/Projects/docs/runs/2026-09-07-wave3-test');
  } finally {
    globalThis.document.getElementById = oldGet;
  }
});

test('mountTeamChart throws error when container element is missing', async () => {
  const app = await freshApp();
  assert.equal(typeof app.mountTeamChart, 'function');
  assert.throws(() => app.mountTeamChart(null), /container element is required/);
});

test('handleChartLayoutChange updates state.teams and slot team assignments', async () => {
  const app = await freshApp();
  const nextLayout = {
    teams: [
      { id: 'custom-alpha', name: 'Alpha', members: [] },
      { id: 'custom-beta', name: 'Beta', members: [] },
    ],
    lanes: [
      { id: 'L0', role: 'critic', teamId: 'custom-beta' },
      { id: 'L1', role: 'integration', teamId: 'custom-alpha' },
    ],
  };
  app.handleChartLayoutChange(nextLayout);
  assert.equal(app.state.teams[0].id, 'custom-alpha');
  assert.equal(app.state.teams[1].id, 'custom-beta');
  assert.equal(app.state.integration.teamId, 'custom-alpha');
});

test('loadPreset migrates preset layout to schemaVersion 2 with valid teamId', async () => {
  const app = await freshApp();
  const v1Preset = {
    id: 'test-preset',
    name: 'Test Preset',
    lanes: [
      { role: 'critic', modelId: 'opus-5' },
      { role: 'writer', modelId: 'sonnet-5' },
      { role: 'integration', modelId: 'fable-5-1' },
    ],
  };
  app.loadPreset(v1Preset);
  assert.ok(Array.isArray(app.state.teams));
  assert.ok(app.state.teams.length >= 1);
  assert.equal(app.state.slots.critic[0].teamId, 'all-lanes');
  assert.equal(app.state.slots.writer[0].teamId, 'all-lanes');
  assert.equal(app.state.integration.teamId, 'integration');
  const layout = app.buildLayout();
  assert.equal(layout.schemaVersion, 2);
});

test('applySavedLayout migrates v1 saved layout to schemaVersion 2', async () => {
  const app = await freshApp();
  const v1SavedLayout = {
    schemaVersion: 1,
    title: 'V1 Plan',
    planId: '2026-09-01-v1-plan',
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5' },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
      { id: 'L2', role: 'integration', modelId: 'fable-5-1' },
    ],
  };
  app.applySavedLayout(v1SavedLayout);
  assert.ok(app.state.teams.length >= 2);
  assert.equal(app.state.teams[0].id, 'all-lanes');
  assert.equal(app.state.teams[1].id, 'integration');
  assert.equal(app.state.slots.critic[0].teamId, 'all-lanes');
  assert.equal(app.state.slots.writer[0].teamId, 'all-lanes');
  assert.equal(app.state.integration.teamId, 'integration');
  const layout = app.buildLayout();
  assert.equal(layout.schemaVersion, 2);
});

test('loadPlanIntoBoard without Teams section migrates to All lanes and Integration (Decision 5)', async () => {
  const app = await freshApp();
  const parsed = {
    title: 'Plan Without Teams',
    lanes: [
      { id: 'L0', role: 'critic', title: 'Critic', modelId: 'opus-5' },
      { id: 'L1', role: 'writer', title: 'Writer', modelId: 'sonnet-5' },
      { id: 'L2', role: 'integration', title: 'Integration', modelId: 'fable-5-1' },
    ],
  };
  const markdown = '# Plan Without Teams\n\n## Lanes\n\n### Lane 0: Critic\n';
  app.loadPlanIntoBoard(parsed, markdown);
  assert.equal(app.state.teams.length, 2);
  assert.equal(app.state.teams[0].id, 'all-lanes');
  assert.equal(app.state.teams[1].id, 'integration');
  assert.equal(app.state.slots.critic[0].teamId, 'all-lanes');
  assert.equal(app.state.slots.writer[0].teamId, 'all-lanes');
  assert.equal(app.state.integration.teamId, 'integration');
});

test('mountTeamChart options contract: accepts getLayout, onLayoutChange, and fetchJson', async () => {
  const app = await freshApp();
  const makeNode = (tagName, ownerDocument) => {
    const children = [];
    const attributes = new Map();
    const classes = new Set();
    const node = {
      nodeType: 1,
      tagName,
      ownerDocument,
      children,
      textContent: '',
      className: '',
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
      },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      getAttribute(name) { return attributes.get(name) || null; },
      removeAttribute(name) { attributes.delete(name); },
      appendChild(child) {
        child.parentNode = node;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const index = children.indexOf(child);
        if (index >= 0) children.splice(index, 1);
        child.parentNode = null;
        return child;
      },
      querySelector() { return null; },
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(node, 'firstChild', {
      get() { return children[0] || null; },
    });
    return node;
  };
  const chartDocument = {
    createElement(tagName) { return makeNode(tagName, chartDocument); },
    createElementNS(_namespace, tagName) { return makeNode(tagName, chartDocument); },
  };
  const container = makeNode('div', chartDocument);
  const res = app.mountTeamChart(container, {
    getLayout: () => ({
      schemaVersion: 2,
      coordinator: { modelId: 'opus-5', effort: 'high' },
      teams: [
        { id: 'alpha', name: 'Alpha', members: ['L0'], loop: { maxRounds: 3, stopOn: null } },
        { id: 'integration', name: 'Integration', members: ['L1'], loop: { maxRounds: 1, stopOn: null } },
      ],
      lanes: [
        { id: 'L0', title: 'Critic', role: 'critic', modelId: 'opus-5', teamId: 'alpha' },
        { id: 'L1', title: 'Integration', role: 'integration', modelId: 'fable-5-1', teamId: 'integration' },
      ],
    }),
    onLayoutChange: () => {},
    fetchJson: async () => ({}),
  });
  assert.equal(typeof res.update, 'function');
  assert.equal(typeof res.setMode, 'function');
  assert.equal(typeof res.destroy, 'function');
  res.destroy();
  assert.equal(container.children.length, 0);
  assert.throws(() => app.mountTeamChart(null), /container element is required/);
});

function installTeamRenderDom() {
  const oldGet = globalThis.document.getElementById;
  const oldCreate = globalThis.document.createElement;
  const oldCreateText = globalThis.document.createTextNode;
  const doc = globalThis.document;
  const created = [];
  const teamsList = {
    innerHTML: '',
    children: [],
    appendChild(child) { this.children.push(child); return child; },
  };
  Object.defineProperty(teamsList, 'innerHTML', {
    get() { return this._innerHTML || ''; },
    set(value) { this._innerHTML = String(value); this.children = []; },
  });
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(), value: '', checked: false, textContent: '', children: [],
      classList: { toggle() {}, contains() { return false; } },
      setAttribute(name, value) { attrs.set(name, String(value)); if (name === 'checked') node.checked = true; },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      removeAttribute(name) { attrs.delete(name); if (name === 'checked') node.checked = false; },
      hasAttribute(name) { return attrs.has(name); },
      appendChild(child) { node.children.push(child); return child; },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      focus() { doc.activeElement = node; },
      async dispatch(type, event) {
        const ev = event || { target: node, stopPropagation() {} };
        for (const fn of listeners.get(type) || []) await fn(ev);
      },
    };
    created.push(node);
    return node;
  };
  const walk = (node, result = []) => {
    for (const child of node.children || []) {
      result.push(child);
      walk(child, result);
    }
    return result;
  };
  doc.getElementById = (id) => id === 'teams-list' ? teamsList : null;
  doc.createElement = (tag) => makeNode(tag);
  doc.createTextNode = (text) => ({ textContent: String(text) });
  doc.querySelectorAll = () => walk(teamsList).filter((node) => typeof node.getAttribute === 'function');
  return {
    teamsList,
    nodes: () => walk(teamsList),
    restore() {
      doc.getElementById = oldGet;
      doc.createElement = oldCreate;
      doc.createTextNode = oldCreateText;
      doc.querySelectorAll = () => [];
    },
  };
}

test('correction 1: chart lane moves update the real slot object and buildLayout teamId', async () => {
  const app = await freshApp();
  const slot = app.state.slots.critic[0];
  app.assignToSlot(slot.uid, 'opus-5');
  const target = app.addTeam('Critic Review');
  const lane = app.buildLayout().lanes.find((item) => item._slotUid === slot.uid);
  app.handleChartLayoutChange({ lanes: [{ id: lane.id, role: 'critic', teamId: target.id }] });
  assert.equal(slot.teamId, target.id);
  assert.equal(app.buildLayout().lanes.find((item) => item._slotUid === slot.uid).teamId, target.id);
});

test('correction 2: team parser warnings merge into parsed warnings and import warnings', async () => {
  const app = await freshApp();
  const markdown = '# Plan\n\n## Teams\n\n### Team: Alpha\n#### Extra heading\n\n## Lanes\n';
  const parsed = { title: 'Plan', lanes: [], warnings: ['lane-warning'] };
  const teamResult = app.parsePlanTeams(markdown);
  assert.ok(teamResult.warnings.some((warning) => String(warning).startsWith('team-nested:')));
  app.loadPlanIntoBoard(parsed, markdown);
  assert.ok(parsed.warnings.some((warning) => warning.startsWith('team-nested:')));
  assert.deepEqual(app.state.writeDialog.importWarnings, parsed.warnings);
  assert.ok(app.state.writeDialog.importWarnings.every((warning) => typeof warning === 'string'));
});

test('correction 3: chart getRunTreePath prefers the input and otherwise computes the default', async () => {
  const app = await freshApp();
  const input = { value: '' };
  const oldGet = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => id === 'run-tree-path-input' ? input : null;
  try {
    app.state.targetDocsDir = '/docs';
    app.state.planId = 'imported-plan';
    assert.equal(app.getRunTreePath(), '/docs/runs/imported-plan');
    input.value = '/docs/runs/typed-plan';
    assert.equal(app.getRunTreePath(), '/docs/runs/typed-plan');
  } finally {
    globalThis.document.getElementById = oldGet;
  }
});

test('correction 4: Chart mode buttons call chart.setMode and reflect aria-pressed', async () => {
  const app = await freshApp();
  const buttons = new Map([
    ['chart-mode-planned', { attrs: new Map(), setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k); } }],
    ['chart-mode-live', { attrs: new Map(), setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k); } }],
  ]);
  const oldGet = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => buttons.get(id) || null;
  const modes = [];
  app.setChartInstanceForTests({ setMode(mode) { modes.push(mode); } });
  try {
    app.applyChartMode('planned');
    app.applyChartMode('live');
    assert.deepEqual(modes, ['planned', 'live']);
    assert.equal(buttons.get('chart-mode-live').getAttribute('aria-pressed'), 'true');
    assert.equal(buttons.get('chart-mode-planned').getAttribute('aria-pressed'), 'false');
  } finally {
    globalThis.document.getElementById = oldGet;
  }
});

test('correction 5: team edge checkboxes update layout edges and deletion cleans them', async () => {
  const app = await freshApp();
  const dom = installTeamRenderDom();
  try {
    const alpha = app.addTeam('Alpha');
    const beta = app.addTeam('Beta');
    app.renderTeamsStrip(app.buildLayout(), []);
    const hands = dom.nodes().find((node) => typeof node.getAttribute === 'function' && node.getAttribute('data-focus-key') === `team-handsTo:${alpha.id}:${beta.id}`);
    assert.ok(hands, 'expected a Hands to checkbox for the other team');
    hands.checked = true;
    await hands.dispatch('change');
    assert.deepEqual(app.buildLayout().teams.find((team) => team.id === alpha.id).handsTo, [beta.id]);
    app.deleteTeam(beta.id);
    assert.ok(!app.state.teams.some((team) => (team.handsTo || []).includes(beta.id)));
    assert.ok(!app.state.teams.some((team) => (team.dependsOn || []).includes(beta.id)));
  } finally {
    dom.restore();
  }
});

test('correction 6: a new team has no half-set loop and choosing a judge fills empty stopOn', async () => {
  const app = await freshApp();
  const dom = installTeamRenderDom();
  try {
    const team = app.addTeam('Loop Team');
    assert.equal(team.loop.judge, null);
    assert.equal(team.loop.stopOn, null);
    app.renderTeamsStrip(app.buildLayout(), []);
    const judge = dom.nodes().find((node) => typeof node.getAttribute === 'function' && node.getAttribute('aria-label') === `Team ${team.name} judge model`);
    judge.value = 'sonnet-5';
    await judge.dispatch('change');
    assert.equal(team.loop.stopOn, 'the landing review returns PASS');
  } finally {
    dom.restore();
  }
});

test('fresh page boot has no initial team loop or landing-team warnings', async () => {
  const app = await freshApp();
  const layout = app.buildLayout();
  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((warning) => warning.code === 'team-loop-half-set'));
  assert.ok(!warnings.some((warning) => warning.code === 'team-empty' && warning.teamId === 'all-lanes'));

  const dom = installTeamRenderDom();
  try {
    app.renderTeamsStrip(layout, warnings);
    const stopOn = dom.nodes().find((node) => node.getAttribute?.('data-focus-key') === 'team-stop-on:all-lanes');
    assert.ok(stopOn, 'expected the All lanes stop condition input');
    assert.equal(stopOn.getAttribute('value'), '');
  } finally {
    dom.restore();
  }
});

test('correction 7: team ids use the name slug, collide with suffixes, and survive renaming', async () => {
  const app = await freshApp();
  const one = app.addTeam('Same Name');
  const two = app.addTeam('Same Name');
  assert.equal(one.id, 'team-same-name');
  assert.equal(two.id, 'team-same-name-2');
  const emptyName = app.addTeam('');
  assert.equal(emptyName.id, 'team');
  app.state.teams[0].handsTo = [one.id];
  one.name = 'Renamed Team';
  assert.equal(one.id, 'team-same-name');
  assert.ok(app.buildLayout().teams[0].handsTo.includes(one.id));
});

test('correction 8: v1 migration fallback creates only the required default teams and exact defaults', async () => {
  const app = await freshApp();
  app.applySavedLayout({ schemaVersion: 1, title: 'V1', planId: 'v1-plan', lanes: [{ id: 'L0', role: 'writer', modelId: 'sonnet-5' }] });
  assert.deepEqual(app.state.teams.map((team) => team.id), ['all-lanes']);
  const team = app.state.teams[0];
  assert.equal(team.review, null);
  assert.deepEqual(team.loop, { maxRounds: 3, judge: null, stopOn: null });
  assert.deepEqual(team.handsTo, []);
  assert.deepEqual(team.dependsOn, []);
});

test('correction 9: deleting a focused team restores focus to a surviving card or Add team', async () => {
  const app = await freshApp();
  const dom = installTeamRenderDom();
  try {
    const removable = app.addTeam('Removable');
    app.addTeam('Survivor');
    app.renderTeamsStrip(app.buildLayout(), []);
    const deleteButton = dom.nodes().find((node) => typeof node.getAttribute === 'function' && node.getAttribute('data-focus-key') === `team-delete:${removable.id}`);
    deleteButton.focus();
    await deleteButton.dispatch('click');
    assert.notEqual(globalThis.document.activeElement, globalThis.document.body);
    assert.match(globalThis.document.activeElement.getAttribute('data-focus-key'), /^team-name:|^add-team$/);
  } finally {
    dom.restore();
  }
});

test('correction 10: app does not call the removed checkTeamRules export', () => {
  const { js } = readAll();
  assert.ok(!js.includes('checkTeamRules'), 'checkLayout is the sole team warning source');
});

test('correction 11: every rendered team Delete button has the team name aria-label', async () => {
  const app = await freshApp();
  const dom = installTeamRenderDom();
  try {
    app.renderTeamsStrip(app.buildLayout(), []);
    const buttons = dom.nodes().filter((node) => typeof node.getAttribute === 'function' && node.getAttribute('data-focus-key')?.startsWith('team-delete:'));
    assert.ok(buttons.length > 0);
    for (const button of buttons) {
      const teamId = button.getAttribute('data-team-id');
      const team = app.state.teams.find((candidate) => candidate.id === teamId);
      assert.equal(button.getAttribute('aria-label'), `Delete team ${team.name}`);
    }
  } finally {
    dom.restore();
  }
});

test('correction 12: a preview with teamsProseDropped shows the warning before Confirm', async () => {
  const doc = installWriteFlowDom();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/lane-planner/preview')) {
      return { ok: true, status: 200, json: async () => ({ exists: false, text: '# preview', teamsProseDropped: true }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    const app = await import(`${pathToFileURL(APP_JS_PATH).href}?t=${Date.now()}-${Math.random()}`);
    await doc.getElementById('write-preview-btn').dispatch('click');
    assert.ok(!doc.getElementById('write-teams-prose-warning').hasAttribute('hidden'));
    assert.match(fs.readFileSync(HTML_PATH, 'utf8'), /The Teams section in the file contained text outside the generated format and will be replaced\./);
    void app;
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('correction 15: the preview teams prose warning survives a successful write and keeps its list', async () => {
  const doc = installWriteFlowDom();
  const warning = doc.getElementById('write-teams-prose-warning');
  const warningList = doc.getElementById('write-teams-prose-warning-list');
  warningList.innerHTML = '<li>Unexpected prose</li>';
  const oldFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    if (String(url).includes('/api/lane-planner/preview')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          exists: false,
          text: '# preview',
          report: { teamsProseDropped: true },
        }),
      };
    }
    if (String(url).includes('/api/lane-planner/write')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ written: ['/a/PLAN.md'], scriptExitCode: 0 }),
      };
    }
    throw new Error('unexpected request');
  };
  try {
    const app = await import(`${pathToFileURL(APP_JS_PATH).href}?t=${Date.now()}-${Math.random()}`);
    app.loadPreset(PRESETS[0]);
    await doc.getElementById('write-preview-btn').dispatch('click');
    assert.ok(!warning.hasAttribute('hidden'));
    await doc.getElementById('write-confirm-btn').dispatch('click');
    assert.deepEqual(
      requests.filter((url) => url.includes('/api/lane-planner/')),
      ['/api/lane-planner/preview', '/api/lane-planner/write'],
    );
    assert.ok(!warning.hasAttribute('hidden'), 'expected the preview warning to remain visible after writing');
    assert.equal(warningList.innerHTML, '<li>Unexpected prose</li>', 'expected the preview warning list to remain intact after writing');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('correction 16: a preview without teams prose drops keeps the warning hidden after a successful write', async () => {
  const doc = installWriteFlowDom();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/lane-planner/preview')) {
      return { ok: true, status: 200, json: async () => ({ exists: false, text: '# preview', report: { teamsProseDropped: false } }) };
    }
    if (String(url).includes('/api/lane-planner/write')) {
      return { ok: true, status: 200, json: async () => ({ written: ['/a/PLAN.md'], scriptExitCode: 0 }) };
    }
    throw new Error('unexpected request');
  };
  try {
    const app = await import(`${pathToFileURL(APP_JS_PATH).href}?t=${Date.now()}-${Math.random()}`);
    app.loadPreset(PRESETS[0]);
    await doc.getElementById('write-preview-btn').dispatch('click');
    await doc.getElementById('write-confirm-btn').dispatch('click');
    assert.ok(doc.getElementById('write-teams-prose-warning').hasAttribute('hidden'));
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('correction 17: long team names produce distinct catalog-valid ids within 40 characters', async () => {
  const app = await freshApp();
  const longName = 'a'.repeat(60);
  const one = app.addTeam(longName);
  const two = app.addTeam(longName);
  const idRule = /^[a-z0-9][a-z0-9-]{1,39}$/;
  assert.ok(one.id.length <= 40);
  assert.ok(two.id.length <= 40);
  assert.match(one.id, idRule);
  assert.match(two.id, idRule);
  assert.notEqual(one.id, two.id);
});

test('long team names trimmed at the slug limit do not end ids with hyphens', async () => {
  const app = await freshApp();
  const longName = `${'a'.repeat(31)} ${'b'.repeat(28)}`;
  const one = app.addTeam(longName);
  const two = app.addTeam(longName);

  for (const team of [one, two]) {
    assert.ok(team.id.length <= 40);
    assert.doesNotMatch(team.id, /-$/);
    assert.doesNotMatch(team.id, /--/);
  }
  assert.notEqual(one.id, two.id);
});

test('correction 13: save and reload preserves teams, lane teamIds, and team warning overrides', async () => {
  const app = await freshApp();
  const kept = app.addTeam('Kept Team');
  kept.mandate = 'Protect the interface';
  kept.review = { modelId: 'sonnet-5', effort: 'xhigh' };
  kept.loop = { maxRounds: 7, judge: { modelId: 'opus-5', effort: 'high' }, stopOn: 'typed stop' };
  kept.handsTo = ['integration'];
  kept.dependsOn = ['all-lanes'];
  app.state.slots.critic[0].assigned = { modelId: 'opus-5', title: 'Critic', effort: 'high' };
  app.state.slots.critic[0].teamId = kept.id;
  app.state.overrides.push({ slotUid: `team:${kept.id}`, teamId: kept.id, code: 'team-empty', message: 'kept', keptAt: '2026-09-07T00:00:00Z' });
  const saved = JSON.parse(JSON.stringify(app.toSavedLayoutPayload(app.buildLayoutForSave())));
  const fresh = await freshApp();
  fresh.applySavedLayout(saved);
  const reloaded = fresh.state.teams.find((team) => team.id === kept.id);
  for (const field of ['id', 'name', 'mandate', 'review', 'loop', 'handsTo', 'dependsOn']) {
    assert.deepEqual(reloaded[field], kept[field], `expected saved team field ${field} to survive reload`);
  }
  assert.equal(fresh.buildLayout().lanes.find((lane) => lane.title === 'Critic').teamId, kept.id);
  assert.ok(fresh.buildLayout().overrides.some((override) => override.teamId === kept.id && override.code === 'team-empty'));
});

test('correction 14: docs describe Chart controls, team edges, loop fill, and stable ids', () => {
  const manual = fs.readFileSync(path.join(ROOT, 'docs', 'USER-MANUAL.md'), 'utf8');
  // Older HANDOFF entries move to docs/archive/HANDOFF-archive.md; read both.
  const handoff = ['HANDOFF.md', path.join('archive', 'HANDOFF-archive.md')]
    .map((rel) => fs.readFileSync(path.join(ROOT, 'docs', rel), 'utf8'))
    .join('\n');
  assert.match(manual, /Planned \/ Live control/);
  assert.match(manual, /Hands to and Depends on/);
  assert.match(manual, /fills in `the landing review returns PASS`/);
  assert.match(manual, /never changes its id/);
  assert.match(manual, /Writing a plan replaces an existing Teams section in full and drops any hand-written text inside it\. The Write dialog warns before that happens\./);
  assert.match(handoff, /Verified with 146 tests passing from `node --test tests\/lane-planner-page\.test\.js`/);
  assert.doesNotMatch(handoff, /119 unit tests|671-test test suite/);
});
