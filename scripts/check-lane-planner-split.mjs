#!/usr/bin/env node
// Pure-code-motion checker for the Lane Planner app.js split
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
//
// Usage:
//   node scripts/check-lane-planner-split.mjs <baseline-sha>
//   node scripts/check-lane-planner-split.mjs --baseline-file <path> [--dir <dir>] [--allow <file>]
//   add --manifest <file> to either form to also check where each statement lives
//
// Reads app.js as it was at the baseline commit (git show), splits it into
// top-level statements, and checks that every one of them (every function,
// async function, const and let declaration, and every other top-level
// statement such as `boot();`) appears exactly once across the current
// dashboard/lane-planner/*.js split module set, with an identical text after
// whitespace normalization. `export` prefixes, import lines and export lists
// are ignored, since moving code between modules must change those.
//
// The allowlist file (default scripts/check-lane-planner-split.allow.json)
// names the only permitted differences:
//   substitutions: [{ name, from, to, reason }] - inside the named baseline
//     declaration, `from` may be replaced by `to` (a direct assignment to
//     another module's `let` replaced by that module's setter call).
//   added: [{ name, reason }] - new top-level declarations the split may
//     introduce (the setters).
//   foreignAssignments: [{ file, name, reason }] - a module that may assign
//     a same-named `let` owned by another module (for example a local
//     variable that shadows it). Otherwise any such assignment fails.
// Anything else is reported and the exit code is 1.
//
// With --manifest <file> (scripts/check-lane-planner-split.manifest.json),
// every baseline statement must also sit in its assigned module. The
// manifest maps baseline line ranges (the line a statement starts on) to a
// destination module; a statement whose destination file does not exist
// yet (a module a later section creates) must still be in app.js. Every
// split module file must be named in the manifest, and every baseline
// statement must fall in exactly one range.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Modules that lived beside app.js before the split. They are not app.js
// code, so they are not part of the split module set.
export const SIBLING_MODULES = ['catalog.js', 'dialogs.js', 'generator.js', 'rules.js', 'run-view.js', 'team-chart.js'];

const KEYWORDS_BEFORE_REGEX = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'await', 'yield',
]);

/**
 * Splits JavaScript source into top-level statements. Returns
 * [{ text, start, end }]. Comments and whitespace between statements are
 * dropped. Strings, template literals (with nested ${...}), comments and
 * regular expression literals are skipped so their brackets never count.
 */
export function splitTopLevel(src) {
  const statements = [];
  let i = 0;
  let depth = 0;
  let stmtStart = -1;
  let lastSig = '';      // last significant character outside strings/comments
  let lastWord = '';     // last identifier-like word, for regex detection
  // Stack of brace depths at which a template literal's ${ was opened.
  const templateStack = [];

  const endStatement = (endIndex) => {
    statements.push({ text: src.slice(stmtStart, endIndex), start: stmtStart, end: endIndex });
    stmtStart = -1;
  };

  const skipTemplateBody = () => {
    // i points just after an opening backtick or a closing } of ${...}.
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { i += 1; return false; }
      if (c === '$' && src[i + 1] === '{') {
        i += 2;
        templateStack.push(depth);
        depth += 1;
        return true;
      }
      i += 1;
    }
    throw new Error('unterminated template literal');
  };

  const nextSignificantWord = (from) => {
    let j = from;
    for (;;) {
      while (j < src.length && /\s/.test(src[j])) j += 1;
      if (src.startsWith('//', j)) { while (j < src.length && src[j] !== '\n') j += 1; continue; }
      if (src.startsWith('/*', j)) { const k = src.indexOf('*/', j + 2); j = k < 0 ? src.length : k + 2; continue; }
      break;
    }
    const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(j, j + 40));
    return m ? m[0] : '';
  };

  const blockStatement = (text) => /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\b|class\b)|^(?:if|for|while|try|switch|do)\b|^\{/.test(text);

  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];

    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const k = src.indexOf('*/', i + 2);
      if (k < 0) throw new Error('unterminated block comment');
      i = k + 2;
      continue;
    }
    if (/\s/.test(c)) { i += 1; continue; }

    if (stmtStart < 0) {
      if (c === ';') { i += 1; continue; }
      stmtStart = i;
    }

    if (c === '"' || c === "'") {
      i += 1;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i += 1;
        if (src[i] === '\n') throw new Error(`unterminated string at offset ${i}`);
        i += 1;
      }
      i += 1;
      lastSig = c; lastWord = '';
      continue;
    }
    if (c === '`') {
      i += 1;
      skipTemplateBody();
      lastSig = '`'; lastWord = '';
      continue;
    }
    if (c === '/') {
      const regexAllowed = lastSig === '' || '(,=:[!&|?{};+-*%<>~^'.includes(lastSig)
        || (/[\w$]/.test(lastSig) && KEYWORDS_BEFORE_REGEX.has(lastWord));
      if (regexAllowed) {
        i += 1;
        let inClass = false;
        while (i < src.length) {
          const r = src[i];
          if (r === '\\') { i += 2; continue; }
          if (r === '\n') throw new Error(`unterminated regular expression at offset ${i}`);
          if (inClass) { if (r === ']') inClass = false; }
          else if (r === '[') inClass = true;
          else if (r === '/') break;
          i += 1;
        }
        i += 1;
        while (i < src.length && /[a-z]/i.test(src[i])) i += 1;
        lastSig = ')'; lastWord = '';
        continue;
      }
    }

    if (/[A-Za-z_$0-9]/.test(c)) {
      const m = /^[\w$]+/.exec(src.slice(i, i + 200));
      lastWord = m[0];
      i += lastWord.length;
      lastSig = 'a';
      continue;
    }

    if (c === '(' || c === '[' || c === '{') {
      depth += 1;
    } else if (c === ')' || c === ']') {
      depth -= 1;
    } else if (c === '}') {
      if (templateStack.length && templateStack[templateStack.length - 1] === depth - 1) {
        templateStack.pop();
        depth -= 1;
        i += 1;
        skipTemplateBody();
        lastSig = '`'; lastWord = '';
        continue;
      }
      depth -= 1;
      if (depth === 0 && stmtStart >= 0 && blockStatement(src.slice(stmtStart, i))) {
        const following = nextSignificantWord(i + 1);
        if (!['else', 'catch', 'finally', 'while'].includes(following)) {
          i += 1;
          endStatement(i);
          lastSig = '}'; lastWord = '';
          continue;
        }
      }
    } else if (c === ';' && depth === 0) {
      i += 1;
      endStatement(i);
      lastSig = ';'; lastWord = '';
      continue;
    }
    if (depth < 0) throw new Error(`unbalanced bracket at offset ${i}`);
    lastSig = c; lastWord = '';
    i += 1;
  }
  if (stmtStart >= 0) {
    const tail = src.slice(stmtStart).trim();
    if (tail) statements.push({ text: tail, start: stmtStart, end: src.length });
  }
  if (depth !== 0) throw new Error(`unbalanced brackets at end of file (depth ${depth})`);
  return statements;
}

/**
 * Collapses whitespace runs outside literals to one space. The contents of
 * string, template and regular expression literals are kept byte for byte
 * (a template literal's ${...} code included), because whitespace inside
 * them is behavior: re-indenting a multi-line template changes its text.
 */
export function normalize(text, { blankLiterals = false } = {}) {
  let out = '';
  let i = 0;
  let lastSig = '';
  let lastWord = '';

  // Returns the index just after the literal that starts at `start`.
  const skipQuoted = (start) => {
    const q = text[start];
    let j = start + 1;
    while (j < text.length && text[j] !== q) j += text[j] === '\\' ? 2 : 1;
    return j + 1;
  };
  const skipRegex = (start) => {
    let j = start + 1;
    let inClass = false;
    while (j < text.length) {
      const r = text[j];
      if (r === '\\') { j += 2; continue; }
      if (inClass) { if (r === ']') inClass = false; }
      else if (r === '[') inClass = true;
      else if (r === '/') break;
      j += 1;
    }
    j += 1;
    while (j < text.length && /[a-z]/i.test(text[j])) j += 1;
    return j;
  };
  const skipTemplate = (start) => {
    let j = start + 1;
    while (j < text.length) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') return j + 1;
      if (c === '$' && text[j + 1] === '{') {
        j += 2;
        let depth = 1;
        while (j < text.length && depth > 0) {
          const d = text[j];
          if (d === '"' || d === "'") { j = skipQuoted(j); continue; }
          if (d === '`') { j = skipTemplate(j); continue; }
          if (d === '{') depth += 1;
          else if (d === '}') depth -= 1;
          j += 1;
        }
        continue;
      }
      j += 1;
    }
    return j;
  };

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (/\s/.test(c)) {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      out += ' ';
      continue;
    }
    if (c === '/' && next === '/') {
      const k = text.indexOf('\n', i);
      const end = k < 0 ? text.length : k;
      if (!blankLiterals) out += text.slice(i, end);
      i = end;
      continue;
    }
    if (c === '/' && next === '*') {
      const k = text.indexOf('*/', i + 2);
      const end = k < 0 ? text.length : k + 2;
      if (!blankLiterals) out += text.slice(i, end).replace(/\s+/g, ' ');
      i = end;
      continue;
    }
    let end = -1;
    if (c === '"' || c === "'") end = skipQuoted(i);
    else if (c === '`') end = skipTemplate(i);
    else if (c === '/' && (lastSig === '' || '(,=:[!&|?{};+-*%<>~^'.includes(lastSig)
      || (/[\w$]/.test(lastSig) && KEYWORDS_BEFORE_REGEX.has(lastWord)))) end = skipRegex(i);
    if (end >= 0) {
      out += blankLiterals ? '""' : text.slice(i, end);
      i = end;
      lastSig = ')'; lastWord = '';
      continue;
    }
    if (/[\w$]/.test(c)) {
      const m = /^[\w$]+/.exec(text.slice(i, i + 200));
      out += m[0];
      i += m[0].length;
      lastSig = 'a'; lastWord = m[0];
      continue;
    }
    out += c;
    lastSig = c; lastWord = '';
    i += 1;
  }
  return out.trim();
}

/**
 * Classifies one top-level statement. Returns null for import lines and
 * export lists, which a split is expected to change. Otherwise returns
 * { key, kind, name, body } where body is the normalized text without an
 * `export ` prefix.
 */
export function describeStatement(text) {
  let body = normalize(text);
  if (/^import\b/.test(body)) return null;
  if (/^export\s*(\{|\*)/.test(body)) return null;
  body = body.replace(/^export\s+(?!default\b)/, '');
  let m = /^(async\s+)?function\s*\*?\s*([\w$]+)/.exec(body);
  if (m) return { key: `function ${m[2]}`, kind: m[1] ? 'async function' : 'function', name: m[2], body };
  m = /^class\s+([\w$]+)/.exec(body);
  if (m) return { key: `class ${m[1]}`, kind: 'class', name: m[1], body };
  m = /^(const|let|var)\s+([\w$]+|\{[^=]*\}|\[[^=]*\])/.exec(body);
  if (m) {
    const name = normalize(m[2]);
    return { key: `${m[1]} ${name}`, kind: m[1], name, body };
  }
  return { key: `statement ${body.slice(0, 80)}`, kind: 'statement', name: body.slice(0, 80), body };
}

export function collect(src, fileLabel) {
  const out = [];
  let parts;
  try {
    parts = splitTopLevel(src);
  } catch (err) {
    throw new Error(`${fileLabel}: ${err.message}`);
  }
  let line = 1;
  let pos = 0;
  for (const part of parts) {
    for (; pos < part.start; pos += 1) if (src[pos] === '\n') line += 1;
    const d = describeStatement(part.text);
    if (d) out.push({ ...d, file: fileLabel, line });
  }
  return out;
}

function applySubstitutions(body, subs) {
  let result = body;
  for (const s of subs) {
    const from = normalize(s.from);
    if (!result.includes(from)) return null;
    result = result.split(from).join(normalize(s.to));
  }
  return result;
}

/**
 * Compares the baseline app.js text against the current split module set.
 * modules: [{ file, src }]. allow: { substitutions, added }.
 * Returns { ok, problems: [string], notes: [string] }.
 */
export function compareSplit(baselineSrc, modules, allow = {}) {
  const substitutions = allow.substitutions || [];
  const added = new Set((allow.added || []).map((a) => a.name));
  const problems = [];
  const notes = [];

  const baseline = collect(baselineSrc, 'baseline app.js');
  const current = modules.flatMap(({ file, src }) => collect(src, file));

  const byKey = new Map();
  for (const d of current) {
    if (!byKey.has(d.key)) byKey.set(d.key, []);
    byKey.get(d.key).push(d);
  }
  const baselineKeys = new Set();
  const usedSubs = new Set();

  for (const b of baseline) {
    if (baselineKeys.has(b.key)) {
      problems.push(`baseline has two top-level statements with the key "${b.key}"; the checker cannot tell them apart`);
      continue;
    }
    baselineKeys.add(b.key);
    const matches = byKey.get(b.key) || [];
    if (matches.length === 0) {
      problems.push(`missing: ${b.kind} ${b.name} (in baseline app.js, found in no module)`);
      continue;
    }
    if (matches.length > 1) {
      problems.push(`duplicated: ${b.kind} ${b.name} appears ${matches.length} times (${matches.map((m) => m.file).join(', ')})`);
      continue;
    }
    const cur = matches[0];
    if (cur.body === b.body) continue;
    const subs = substitutions.filter((s) => s.name === b.name);
    const substituted = subs.length ? applySubstitutions(b.body, subs) : null;
    if (substituted !== null && substituted === cur.body) {
      subs.forEach((s) => usedSubs.add(s));
      notes.push(`allowed substitution in ${b.kind} ${b.name} (${cur.file})`);
      continue;
    }
    problems.push(`changed: ${b.kind} ${b.name} in ${cur.file} differs from the baseline${firstDifference(b.body, cur.body)}`);
  }

  for (const d of current) {
    if (baselineKeys.has(d.key)) continue;
    if (added.has(d.name)) {
      notes.push(`allowed addition: ${d.kind} ${d.name} (${d.file})`);
      continue;
    }
    problems.push(`added: ${d.kind} ${d.name} in ${d.file} is not in the baseline and not in the allowlist`);
  }

  // A `let` that moved to another module is a read-only import everywhere
  // else: assigning it there throws at run time, so it must go through the
  // owner's setter. Flag every assignment to another module's `let`.
  const letOwner = new Map();
  for (const d of current) if (d.kind === 'let') letOwner.set(d.name, d.file);
  const allowedForeign = new Set((allow.foreignAssignments || []).map((a) => `${a.file}:${a.name}`));
  for (const { file, src } of modules) {
    const code = normalize(src, { blankLiterals: true });
    for (const [name, owner] of letOwner) {
      if (owner === file || allowedForeign.has(`${file}:${name}`)) continue;
      const esc = name.replace(/[$]/g, '\\$&');
      const assign = new RegExp(`(?:^|[^\\w$.])${esc}\\s*(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?![=>])|(?:\\+\\+|--)\\s*${esc}(?![\\w$])|(?:^|[^\\w$.])${esc}\\s*(?:\\+\\+|--)`);
      if (assign.test(code)) {
        problems.push(`foreign assignment: ${file} assigns ${name}, a let owned by ${owner}; use the owner's setter`);
      }
    }
  }

  for (const s of substitutions) {
    if (!usedSubs.has(s)) notes.push(`allowlisted substitution not used: ${s.name}: ${s.from} -> ${s.to}`);
  }

  return { ok: problems.length === 0, problems, notes, counts: { baseline: baseline.length, current: current.length } };
}

/**
 * Checks where each baseline statement lives against a destination
 * manifest ({ modules: { "<file>": [[firstLine, lastLine], ...] } }, lines
 * of the baseline app.js). modules: [{ file, src }], the current split
 * module set. A destination that is not in the module set yet means the
 * statement must still be in app.js. Returns { ok, problems, placed }
 * where placed counts statements per current file.
 */
export function checkPlacement(baselineSrc, modules, manifest) {
  const problems = [];
  const ranges = [];
  for (const [file, list] of Object.entries(manifest.modules || {})) {
    for (const [from, to] of list) ranges.push({ file, from, to });
  }
  const present = new Set(modules.map((m) => m.file));
  for (const file of present) {
    if (!(file in (manifest.modules || {}))) problems.push(`unknown module: ${file} is not in the manifest`);
  }
  const where = new Map();
  for (const d of modules.flatMap(({ file, src }) => collect(src, file))) {
    if (!where.has(d.key)) where.set(d.key, []);
    where.get(d.key).push(d.file);
  }
  const placed = {};
  for (const b of collect(baselineSrc, 'baseline app.js')) {
    const hits = ranges.filter((r) => b.line >= r.from && b.line <= r.to);
    if (hits.length !== 1) {
      problems.push(`manifest: ${b.kind} ${b.name} (baseline line ${b.line}) falls in ${hits.length} ranges; it must fall in exactly one`);
      continue;
    }
    const assigned = hits[0].file;
    const expected = present.has(assigned) ? assigned : 'app.js';
    const files = where.get(b.key) || [];
    // Missing and duplicated statements are compareSplit's report.
    if (files.length !== 1) continue;
    placed[files[0]] = (placed[files[0]] || 0) + 1;
    if (files[0] !== expected) {
      const why = expected === assigned ? `its manifest module` : `its manifest module ${assigned} does not exist yet, so it stays in app.js`;
      problems.push(`misplaced: ${b.kind} ${b.name} (baseline line ${b.line}) is in ${files[0]}, expected ${expected} (${why})`);
    }
  }
  return { ok: problems.length === 0, problems, placed };
}

function firstDifference(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const from = Math.max(0, i - 30);
  return `\n    baseline: ...${a.slice(from, i + 50)}...\n    current:  ...${b.slice(from, i + 50)}...`;
}

/** app.js first, then every other split module in dir, sorted by name. */
export function splitModuleFiles(dir) {
  const rest = fs.readdirSync(dir)
    .filter((name) => name.endsWith('.js') && name !== 'app.js' && !SIBLING_MODULES.includes(name))
    .sort();
  return ['app.js', ...rest].map((name) => path.join(dir, name));
}

function parseArgs(argv) {
  const opts = {
    dir: path.join(ROOT, 'dashboard/lane-planner'),
    allow: path.join(ROOT, 'scripts/check-lane-planner-split.allow.json'),
  };
  for (let k = 0; k < argv.length; k += 1) {
    const a = argv[k];
    if (a === '--dir') opts.dir = path.resolve(argv[++k]);
    else if (a === '--allow') opts.allow = path.resolve(argv[++k]);
    else if (a === '--baseline-file') opts.baselineFile = path.resolve(argv[++k]);
    else if (a === '--manifest') opts.manifest = path.resolve(argv[++k]);
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (!opts.sha) opts.sha = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (!opts.sha && !opts.baselineFile)) {
    console.log('Usage: node scripts/check-lane-planner-split.mjs <baseline-sha> [--dir <dir>] [--allow <file>] [--manifest <file>]');
    console.log('       node scripts/check-lane-planner-split.mjs --baseline-file <path> [--dir <dir>] [--allow <file>] [--manifest <file>]');
    process.exit(opts.help ? 0 : 2);
  }
  const baselineSrc = opts.baselineFile
    ? fs.readFileSync(opts.baselineFile, 'utf8')
    : execFileSync('git', ['show', `${opts.sha}:dashboard/lane-planner/app.js`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const allow = fs.existsSync(opts.allow) ? JSON.parse(fs.readFileSync(opts.allow, 'utf8')) : {};
  const modules = splitModuleFiles(opts.dir).map((file) => ({ file: path.basename(file), src: fs.readFileSync(file, 'utf8') }));
  const result = compareSplit(baselineSrc, modules, allow);
  if (opts.manifest) {
    const manifest = JSON.parse(fs.readFileSync(opts.manifest, 'utf8'));
    const placement = checkPlacement(baselineSrc, modules, manifest);
    result.problems.push(...placement.problems);
    result.ok = result.ok && placement.ok;
    const counts = Object.entries(placement.placed).map(([f, n]) => `${f} ${n}`).join(', ');
    console.log(`Manifest ${path.basename(opts.manifest)}: statements per module: ${counts}`);
  }

  console.log(`Baseline top-level statements: ${result.counts.baseline}; current: ${result.counts.current} across ${modules.map((m) => m.file).join(', ')}`);
  for (const n of result.notes) console.log(`note: ${n}`);
  if (result.ok) {
    console.log('OK: every baseline top-level statement appears exactly once, unchanged apart from allowlisted substitutions.');
    if (opts.manifest) console.log('OK: every baseline top-level statement is in its manifest module (app.js for modules not created yet).');
    return;
  }
  for (const p of result.problems) console.log(`FAIL: ${p}`);
  console.log(`${result.problems.length} problem(s) found.`);
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`check-lane-planner-split: ${err.message}`);
    process.exit(2);
  }
}
