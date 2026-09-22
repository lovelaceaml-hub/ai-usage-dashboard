// @ts-check
// Behavior tests for scripts/check-lane-planner-split.mjs, the pure-code-
// motion checker for the Lane Planner app.js split
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  splitTopLevel,
  compareSplit,
  splitModuleFiles,
  SIBLING_MODULES,
} from '../scripts/check-lane-planner-split.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHECKER = path.join(ROOT, 'scripts/check-lane-planner-split.mjs');
const FIXTURES = path.join(ROOT, 'tests/fixtures/lane-planner-split');
const BASELINE = path.join(FIXTURES, 'baseline-app.js');
const EMPTY_ALLOW = path.join(ROOT, 'scripts/check-lane-planner-split.allow.json');
const LANE_PLANNER_DIR = path.join(ROOT, 'dashboard/lane-planner');

// Unicode escapes on purpose (never the literal character in this file).
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

function runChecker(args) {
  return spawnSync(process.execPath, [CHECKER, ...args], { cwd: ROOT, encoding: 'utf8' });
}

function modulesIn(dir) {
  return splitModuleFiles(dir).map((file) => ({ file: path.basename(file), src: fs.readFileSync(file, 'utf8') }));
}

test('splitter: strings, template literals, regex literals and comments never count as brackets', () => {
  const parts = splitTopLevel(fs.readFileSync(BASELINE, 'utf8')).map((p) => p.text.split('\n')[0]);
  assert.deepEqual(parts, [
    "import { thing } from './catalog.js';",
    'let state = null;',
    'let nextSeq = 0;',
    'const PATTERN = /[{}]\\/(?:x|y)/g;',
    'const LABEL = `count: ${`${1 + 2}`} {`;',
    'function helper(a, b) {',
    'async function loadThing() {',
    'function render() {',
    'state = { x: 0 };',
    'boot();',
    'export { state, helper, render };',
  ]);
});

test('splitter: every lane-planner .js file splits with nothing but comments and whitespace left between statements', () => {
  for (const name of fs.readdirSync(LANE_PLANNER_DIR).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(LANE_PLANNER_DIR, name), 'utf8');
    const parts = splitTopLevel(src);
    let pos = 0;
    for (const p of [...parts, { start: src.length, end: src.length }]) {
      const gap = src.slice(pos, p.start).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/[\s;]/g, '');
      assert.equal(gap, '', `${name}: unparsed text before offset ${p.start}`);
      pos = p.end;
    }
  }
});

test('a fixture with moved functions and changed indentation passes', () => {
  const result = compareSplit(fs.readFileSync(BASELINE, 'utf8'), modulesIn(path.join(FIXTURES, 'moved')), {});
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
});

test('a fixture with an edited function body fails and names the function', () => {
  const result = compareSplit(fs.readFileSync(BASELINE, 'utf8'), modulesIn(path.join(FIXTURES, 'edited')), {});
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /^changed: function helper in util\.js/);
});

test('a setter substitution passes only when it is allowlisted', () => {
  const baseline = fs.readFileSync(BASELINE, 'utf8');
  const modules = modulesIn(path.join(FIXTURES, 'setter'));
  const allow = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'setter/allow.json'), 'utf8'));

  const allowed = compareSplit(baseline, modules, allow);
  assert.deepEqual(allowed.problems, []);
  assert.ok(allowed.notes.some((n) => /allowed substitution in async function loadThing/.test(n)));
  assert.ok(allowed.notes.some((n) => /allowed addition: function setState/.test(n)));

  const bare = compareSplit(baseline, modules, {});
  assert.equal(bare.ok, false);
  assert.ok(bare.problems.some((p) => /^changed: async function loadThing/.test(p)));
  assert.ok(bare.problems.some((p) => /^added: function setState/.test(p)));
});

test('an assignment left behind to a let that moved to another module fails', () => {
  const baseline = fs.readFileSync(BASELINE, 'utf8');
  const modules = modulesIn(path.join(FIXTURES, 'setter'));
  const allow = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'setter/allow.json'), 'utf8'));
  const app = modules.find((m) => m.file === 'app.js');
  const stateMod = modules.find((m) => m.file === 'state.js');
  assert.ok(app && stateMod);

  // The initial assignment stayed in app.js while `let state` moved to
  // state.js: as a real module this throws "Assignment to constant variable".
  const leftBehind = [
    { file: 'app.js', src: app.src.replace('boot();', 'state = { x: 0 };\n\nboot();') },
    { file: 'state.js', src: stateMod.src.replace('\nstate = { x: 0 };\n', '\n') },
  ];
  const result = compareSplit(baseline, leftBehind, allow);
  assert.ok(result.problems.some((p) => /^foreign assignment: app\.js assigns state, a let owned by state\.js/.test(p)), result.problems.join('\n'));

  // Assignments inside strings, templates and comments do not count.
  const quoted = [{ file: 'app.js', src: `${app.src}\n// state = null;\nconst note = 'state = 1';\n` }, stateMod];
  assert.ok(!compareSplit(baseline, quoted, allow).problems.some((p) => /^foreign assignment/.test(p)));

  const allowed = compareSplit(baseline, leftBehind, { ...allow, foreignAssignments: [{ file: 'app.js', name: 'state', reason: 'test' }] });
  assert.ok(!allowed.problems.some((p) => /^foreign assignment/.test(p)));
});

test('a dropped statement, a duplicated function and an unlisted new function all fail', () => {
  const baseline = fs.readFileSync(BASELINE, 'utf8');
  const moved = modulesIn(path.join(FIXTURES, 'moved'));
  const app = moved.find((m) => m.file === 'app.js');
  const util = moved.find((m) => m.file === 'util.js');
  assert.ok(app && util);

  const dropped = compareSplit(baseline, [{ file: 'app.js', src: app.src.replace('boot();', '') }, util], {});
  assert.ok(dropped.problems.some((p) => /^missing: statement boot\(\);/.test(p)), dropped.problems.join('\n'));

  const duplicated = compareSplit(baseline, [app, util, { file: 'copy.js', src: util.src }], {});
  assert.ok(duplicated.problems.some((p) => /^duplicated: function helper appears 2 times/.test(p)), duplicated.problems.join('\n'));

  const extra = compareSplit(baseline, [app, { file: 'util.js', src: `${util.src}\nfunction sneaky() {}\n` }], {});
  assert.ok(extra.problems.some((p) => /^added: function sneaky in util\.js/.test(p)), extra.problems.join('\n'));
});

test('a changed let default, a deleted listener and re-indented template text all fail', () => {
  const baseline = [
    'let chartMode = \'planned\';',
    'function banner() {',
    '  return `line one',
    '  line two`;',
    '}',
    'document.addEventListener(\'keydown\', (ev) => { if (ev.key === \'Escape\') close(); });',
    'boot();',
  ].join('\n');

  const changedDefault = compareSplit(baseline, [{ file: 'app.js', src: baseline.replace("'planned'", "'live'") }], {});
  assert.ok(changedDefault.problems.some((p) => /^changed: let chartMode/.test(p)), changedDefault.problems.join('\n'));

  const noListener = compareSplit(baseline, [{ file: 'app.js', src: baseline.replace(/^document\.addEventListener.*$/m, '') }], {});
  assert.ok(noListener.problems.some((p) => /^missing: statement document\.addEventListener\('keydown'/.test(p)), noListener.problems.join('\n'));

  const reindented = baseline.replace('  line two`', '    line two`');
  const templateMoved = compareSplit(baseline, [{ file: 'app.js', src: 'boot();\nlet chartMode = \'planned\';' }, { file: 'banner.js', src: reindented.split('\n').slice(1, 5).join('\n') }, { file: 'keys.js', src: baseline.split('\n')[5] }], {});
  assert.ok(templateMoved.problems.some((p) => /^changed: function banner in banner\.js/.test(p)), templateMoved.problems.join('\n'));

  const codeReindented = baseline.replace('  return `line one', '      return `line one');
  assert.deepEqual(compareSplit(baseline, [{ file: 'app.js', src: codeReindented }], {}).problems, []);
});

test('the module set is app.js plus new files, never the sibling modules', () => {
  const names = splitModuleFiles(LANE_PLANNER_DIR).map((f) => path.basename(f));
  assert.equal(names[0], 'app.js');
  for (const sibling of SIBLING_MODULES) {
    assert.ok(fs.existsSync(path.join(LANE_PLANNER_DIR, sibling)), `missing sibling module ${sibling}`);
    assert.ok(!names.includes(sibling), `${sibling} must not be in the split module set`);
  }
});

test('command line: exit 0 on the moved fixture, exit 1 with a FAIL line on the edited fixture', () => {
  const ok = runChecker(['--baseline-file', BASELINE, '--dir', path.join(FIXTURES, 'moved'), '--allow', EMPTY_ALLOW]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^OK:/m);

  const bad = runChecker(['--baseline-file', BASELINE, '--dir', path.join(FIXTURES, 'edited'), '--allow', EMPTY_ALLOW]);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /^FAIL: changed: function helper in util\.js/m);
});

test('command line: the live app.js matches itself, so the real file is fully understood', () => {
  const res = runChecker(['--baseline-file', path.join(LANE_PLANNER_DIR, 'app.js')]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
});

test('command line: the committed baseline c92a186 is readable through git show', (t) => {
  try {
    execFileSync('git', ['cat-file', '-e', 'c92a186^{commit}'], { cwd: ROOT, stdio: 'pipe' });
  } catch {
    t.skip('baseline commit c92a186 is not in this clone');
    return;
  }
  const res = runChecker(['c92a186']);
  assert.match(res.stdout, /^Baseline top-level statements: \d+/m, res.stdout + res.stderr);
});

test('the checker, its allowlist, this test and the fixtures contain no em or en dash', () => {
  const files = [CHECKER, EMPTY_ALLOW, fileURLToPath(import.meta.url)];
  for (const dir of [FIXTURES, path.join(FIXTURES, 'moved'), path.join(FIXTURES, 'edited'), path.join(FIXTURES, 'setter')]) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isFile()) files.push(full);
    }
  }
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes(EM_DASH), `${file} contains an em dash`);
    assert.ok(!text.includes(EN_DASH), `${file} contains an en dash`);
  }
});
