// @ts-check
// Behavior tests for scripts/check-lane-planner-split.mjs, the pure-code-
// motion checker for the Lane Planner app.js split
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  splitTopLevel,
  compareSplit,
  checkPlacement,
  splitModuleFiles,
  SIBLING_MODULES,
} from '../scripts/check-lane-planner-split.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHECKER = path.join(ROOT, 'scripts/check-lane-planner-split.mjs');
const FIXTURES = path.join(ROOT, 'tests/fixtures/lane-planner-split');
const BASELINE = path.join(FIXTURES, 'baseline-app.js');
const EMPTY_ALLOW = path.join(ROOT, 'scripts/check-lane-planner-split.allow.json');
const MANIFEST = path.join(ROOT, 'scripts/check-lane-planner-split.manifest.json');
const LANE3_ALLOW = path.join(ROOT, 'tests/fixtures/lane-planner-results/split-allow-lane3.json');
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

// The fixture baseline's lines: 7 PATTERN, 10 to 12 helper, 14 to 18
// loadThing; the moved fixture puts PATTERN and helper in util.js.
const FIXTURE_MANIFEST = {
  modules: {
    'app.js': [[1, 6], [8, 9], [13, 13], [19, 32]],
    'util.js': [[7, 7], [10, 12]],
    'later.js': [[14, 18]],
  },
};

test('manifest: statements in their assigned modules pass, and a module not created yet keeps its statements in app.js', () => {
  const result = checkPlacement(fs.readFileSync(BASELINE, 'utf8'), modulesIn(path.join(FIXTURES, 'moved')), FIXTURE_MANIFEST);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.placed, { 'app.js': 7, 'util.js': 2 });
});

test('manifest: a statement in the wrong module fails and names both modules', () => {
  const manifest = { modules: { ...FIXTURE_MANIFEST.modules, 'app.js': [[1, 6], [8, 9], [10, 12], [13, 13], [19, 32]], 'util.js': [[7, 7]] } };
  const result = checkPlacement(fs.readFileSync(BASELINE, 'utf8'), modulesIn(path.join(FIXTURES, 'moved')), manifest);
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, ['misplaced: function helper (baseline line 10) is in util.js, expected app.js (its manifest module)']);
});

test('manifest: a statement moved early into a module a later section creates fails', () => {
  const baseline = fs.readFileSync(BASELINE, 'utf8');
  const moved = modulesIn(path.join(FIXTURES, 'moved'));
  const app = moved.find((m) => m.file === 'app.js');
  const util = moved.find((m) => m.file === 'util.js');
  assert.ok(app && util);
  // loadThing belongs to later.js, which does not exist: it moved to util.js too early.
  const loadThing = baseline.split('\n').slice(13, 18).join('\n');
  assert.ok(app.src.includes(loadThing));
  const early = [
    { file: 'app.js', src: app.src.replace(loadThing, '') },
    { file: 'util.js', src: `${util.src}\n${loadThing}\n` },
  ];
  const result = checkPlacement(baseline, early, FIXTURE_MANIFEST);
  assert.deepEqual(result.problems, ['misplaced: async function loadThing (baseline line 14) is in util.js, expected app.js (its manifest module later.js does not exist yet, so it stays in app.js)']);
  // Once later.js exists, the same statement must be there instead.
  const created = checkPlacement(baseline, [...early, { file: 'later.js', src: '' }], FIXTURE_MANIFEST);
  assert.ok(created.problems.includes('misplaced: async function loadThing (baseline line 14) is in util.js, expected later.js (its manifest module)'), created.problems.join('\n'));
});

test('manifest: an unknown module file and a statement in no range or two ranges fail', () => {
  const baseline = fs.readFileSync(BASELINE, 'utf8');
  const moved = modulesIn(path.join(FIXTURES, 'moved'));
  const unknown = checkPlacement(baseline, [...moved, { file: 'extra.js', src: '' }], FIXTURE_MANIFEST);
  assert.ok(unknown.problems.includes('unknown module: extra.js is not in the manifest'), unknown.problems.join('\n'));

  const gap = checkPlacement(baseline, moved, { modules: { ...FIXTURE_MANIFEST.modules, 'app.js': [[1, 6], [8, 9], [13, 13], [19, 29]] } });
  assert.ok(gap.problems.some((p) => /^manifest: statement boot\(\); \(baseline line 30\) falls in 0 ranges/.test(p)), gap.problems.join('\n'));

  const overlap = checkPlacement(baseline, moved, { modules: { ...FIXTURE_MANIFEST.modules, 'util.js': [[7, 7], [10, 12], [30, 30]] } });
  assert.ok(overlap.problems.some((p) => /^manifest: statement boot\(\); \(baseline line 30\) falls in 2 ranges/.test(p)), overlap.problems.join('\n'));
});

test('manifest: the real manifest covers every c92a186 statement exactly once and the current tree passes it', (t) => {
  try {
    execFileSync('git', ['cat-file', '-e', 'c92a186^{commit}'], { cwd: ROOT, stdio: 'pipe' });
  } catch {
    t.skip('baseline commit c92a186 is not in this clone');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  assert.equal(manifest.baseline, 'c92a186');
  assert.deepEqual(Object.keys(manifest.modules).sort(), [
    'api.js', 'app.js', 'assign.js', 'board.js', 'columns.js', 'focus.js', 'layout.js',
    'layouts-menu.js', 'pool-badges.js', 'preview.js', 'selection.js', 'slot.js', 'state.js',
    'teams-strip.js', 'teams.js', 'tray.js', 'util.js', 'view.js', 'warnings.js',
    'write-dialog.js',
  ]);
  // Results plan 2026-10, Lane 3: that lane's deliberate changes to split
  // modules are listed in its own fixture (it does not own
  // scripts/check-lane-planner-split.allow.json) and merged here with the
  // standing allowlist. Every entry still names its exact from/to text, so
  // anything else still fails. At integration the entries move into the
  // standing allowlist and this merge goes away.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-split-allow-'));
  let res;
  try {
    const standing = JSON.parse(fs.readFileSync(EMPTY_ALLOW, 'utf8'));
    const lane = JSON.parse(fs.readFileSync(LANE3_ALLOW, 'utf8'));
    const merged = path.join(tmp, 'allow.json');
    fs.writeFileSync(merged, JSON.stringify({
      substitutions: [...(standing.substitutions || []), ...(lane.substitutions || [])],
      added: [...(standing.added || []), ...(lane.added || [])],
      foreignAssignments: [...(standing.foreignAssignments || []), ...(lane.foreignAssignments || [])],
    }));
    res = runChecker(['c92a186', '--manifest', MANIFEST, '--allow', merged]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /^OK: every baseline top-level statement is in its manifest module/m);
  assert.doesNotMatch(res.stdout, /allowlisted substitution not used/, 'every lane 3 allowlist entry must still be in use');
  // No split module file outside the manifest, whatever the split has created so far.
  for (const file of splitModuleFiles(LANE_PLANNER_DIR)) {
    assert.ok(path.basename(file) in manifest.modules, `${path.basename(file)} is not in the manifest`);
  }
});

/**
 * Names a split module uses that are top-level declarations of another split
 * module but are neither imported nor declared locally. A missing import
 * passes `node --check` and only throws when that code path runs (Section 2
 * found one that way: a spread `...name()` in a render path the unit tests
 * never reach). Deliberately a superset: it keeps template literal text and
 * skips only comments, quoted strings, import and export lines, property
 * accesses and object literal keys.
 */
function unimportedCrossModuleNames(modules) {
  const owner = new Map();
  const own = new Map();
  const imported = new Map();
  for (const { file, src } of modules) {
    own.set(file, new Set());
    imported.set(file, new Set());
    for (const part of splitTopLevel(src)) {
      const named = /^import\s*\{([^}]*)\}/.exec(part.text);
      if (named) named[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).filter(Boolean).forEach((n) => imported.get(file).add(n));
      const ns = /^import\s*\*\s*as\s+([\w$]+)/.exec(part.text);
      if (ns) imported.get(file).add(ns[1]);
      const decl = /^(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*|const\s+|let\s+)([\w$]+)/.exec(part.text);
      if (decl) { own.get(file).add(decl[1]); owner.set(decl[1], file); }
    }
  }
  const out = [];
  for (const { file, src } of modules) {
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
      .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, '""')
      .replace(/^\s*(?:import|export\s*\{)[^;]*;/gm, ' ')
      .replace(/\.\.\./g, ' ');
    const re = /(?<![.\w$])[A-Za-z_$][\w$]*/g;
    let m;
    const seen = new Set();
    while ((m = re.exec(code))) {
      const name = m[0];
      const home = owner.get(name);
      if (!home || home === file || own.get(file).has(name) || imported.get(file).has(name) || seen.has(name)) continue;
      const before = code.slice(0, m.index).trimEnd().slice(-1);
      const after = code.slice(m.index + name.length).trimStart()[0];
      if (after === ':' && (before === '{' || before === ',')) continue; // object literal key
      seen.add(name);
      out.push(`${file} uses ${name} from ${home} without importing it`);
    }
  }
  return out;
}

// Local variables that share a name with another module's declaration.
const SHADOWED_LOCALS = new Set([
  'focus.js uses el from util.js without importing it', // `for (const el of elements)` in restoreFocus
]);

test('every split module imports each name it uses from another split module', () => {
  const problems = unimportedCrossModuleNames(modulesIn(LANE_PLANNER_DIR)).filter((p) => !SHADOWED_LOCALS.has(p));
  assert.deepEqual(problems, []);
});

test('the import scan catches a missing import behind a spread, and ignores object keys', () => {
  const modules = [
    { file: 'app.js', src: "import { a } from './state.js';\nfunction render() { return [...b().map((x) => x), { c: 1 }, `${a}`]; }\n" },
    { file: 'state.js', src: 'const a = 1;\nfunction b() { return []; }\nconst c = 2;\nexport { a, b, c };\n' },
  ];
  assert.deepEqual(unimportedCrossModuleNames(modules), ['app.js uses b from state.js without importing it']);
});

test('command line: --manifest reports a misplaced statement with exit 1', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-split-manifest-'));
  try {
    const manifestFile = path.join(tmp, 'manifest.json');
    fs.writeFileSync(manifestFile, JSON.stringify({ modules: { ...FIXTURE_MANIFEST.modules, 'util.js': [[7, 7]], 'app.js': [[1, 6], [8, 13], [19, 32]] } }));
    const res = runChecker(['--baseline-file', BASELINE, '--dir', path.join(FIXTURES, 'moved'), '--allow', EMPTY_ALLOW, '--manifest', manifestFile]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /^FAIL: misplaced: function helper \(baseline line 10\) is in util\.js, expected app\.js/m);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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

test('command line: the live split module set matches itself, so every real file is fully understood', () => {
  // Once code has moved out of app.js, "itself" is the whole split module
  // set: app.js plus every module split out of it, as one baseline file.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-split-self-'));
  try {
    const selfBaseline = path.join(tmp, 'all-modules.js');
    fs.writeFileSync(selfBaseline, splitModuleFiles(LANE_PLANNER_DIR).map((f) => fs.readFileSync(f, 'utf8')).join('\n;\n'));
    const res = runChecker(['--baseline-file', selfBaseline]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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
  const files = [CHECKER, EMPTY_ALLOW, MANIFEST, fileURLToPath(import.meta.url)];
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
