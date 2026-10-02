// Behavior tests for the Results data (collector/results/*): one test per
// plan Definition and coordinator ruling, driven by the synthetic fixture
// ledger in tests/fixtures/results/. Every project name here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeResults } from '../collector/results/compute.js';
import { readLedgerText, mapRoleToJobType, mapOutcome, familyId, parseLedgerCsv } from '../collector/results/ledger.js';
import { loadNeverProjects, isConfidentialText } from '../collector/results/privacy.js';
import { FALLBACK_NEVER_PROJECTS, HIDDEN_PROJECT_LABEL, MANIFEST_PATH } from '../collector/results/defaults.js';
import {
  ledgerText,
  makeTempDb,
  MANIFEST_FIXTURE,
  MODEL_WEIGHTS,
  NOW_MS,
} from './fixtures/results/fixture.mjs';

const PRICES = { currency: 'USD', claude: 200, codex: 100, antigravity: 19.99, source: 'default' };
const CONFIG = { modelWeights: MODEL_WEIGHTS };

function run({ db = null, days = 30, project = 'all', text = ledgerText(), never = loadNeverProjects(MANIFEST_FIXTURE), prices = PRICES } = {}) {
  return computeResults({ ledgerText: text, neverProjects: never, prices, db, config: CONFIG, days, project, nowMs: NOW_MS });
}

function group(body, jobType) {
  return body.helperJobs.groups.find((g) => g.jobType === jobType);
}

function row(body, jobType, model, effort) {
  const g = group(body, jobType);
  return g && g.rows.find((r) => r.model === model && r.effort === effort);
}

/** Runs `fn` with a seeded temp database, always cleaning up. */
function withDb(opts, fn) {
  const t = makeTempDb(opts);
  try {
    return fn(t.db);
  } finally {
    t.cleanup();
  }
}

test('CSV parser: quotes, embedded commas and newlines, BOM, short rows', () => {
  const { header, rows } = parseLedgerCsv('﻿a,b,c\n"x, y","line1\nline2","say ""hi"""\nshort\n');
  assert.deepEqual(header, ['a', 'b', 'c']);
  assert.deepEqual(rows[0], { a: 'x, y', b: 'line1\nline2', c: 'say "hi"' });
  assert.deepEqual(rows[1], { a: 'short', b: '', c: '' });
});

test('mappings: job type from role, legacy names, outcomes, family id', () => {
  assert.equal(mapRoleToJobType('executor'), 'build');
  assert.equal(mapRoleToJobType('luna'), 'build');
  for (const r of ['independent-reviewer', 'critic', 'document-fact-reviewer', 'sol', 'terra', 'reviewer']) {
    assert.equal(mapRoleToJobType(r), 'review', r);
  }
  assert.equal(mapRoleToJobType('explorer'), 'explore');
  assert.equal(mapRoleToJobType('doc-writer'), 'docs');
  assert.equal(mapRoleToJobType('hygiene'), 'other');
  for (const o of ['pass', 'success', 'landed', 'ok']) assert.equal(mapOutcome(o).outcome, 'pass', o);
  for (const o of ['fail', 'expected-timeout', 'partial']) assert.equal(mapOutcome(o).outcome, 'fail', o);
  assert.equal(mapOutcome('blocked').outcome, 'blocked');
  assert.deepEqual(mapOutcome('something-new'), { outcome: 'fail', inferred: true });
  assert.equal(familyId('job-7-r2'), 'job-7');
  assert.equal(familyId('job-7-resume'), 'job-7');
  assert.equal(familyId('job-7-RESUME3'), 'job-7');
  assert.equal(familyId('job-7'), 'job-7');
});

test('dedupe keeps the last row per dispatch_id and attempt; a blank attempt is attempt 1', () => {
  const { jobs } = readLedgerText(ledgerText());
  const b1 = jobs.filter((j) => j.dispatchId === 'b1');
  assert.equal(b1.length, 1, 'setup row replaced by the final row');
  assert.equal(b1[0].outcome, 'pass');
  const b4 = jobs.find((j) => j.dispatchId === 'b4');
  assert.equal(b4.attempt, 1);
  assert.equal(b4.outcome, 'pass', 'outcome ok counts as pass');
});

test('skipped rows: malformed, stub or none model, role none, running; setup row removed by dedupe', () => {
  const { body } = run();
  assert.equal(body.helperJobs.skippedRows, 5);
  const allModels = body.helperJobs.groups.flatMap((g) => g.rows.map((r) => r.model));
  assert.ok(!allModels.includes('stub') && !allModels.includes('none'));
});

test('build row: jobs, families, first try, rework, median time, tokens, dollars, weekly share', () => {
  withDb({}, (db) => {
    const { status, body } = run({ db });
    assert.equal(status, 200);
    const r = row(body, 'build', 'gpt-6-luna', 'high');
    assert.ok(r, 'gpt-6-luna high row');
    // Jobs are (family, attempt): b1, b2 attempt 1, b2 attempt 2, b3 (the resume
    // is the same attempt), b4 (blank attempt), b5 (legacy role "luna").
    assert.equal(r.jobs, 6);
    assert.equal(r.families, 5);
    assert.equal(r.firstTryPct, 80, 'b2 failed its first attempt; b3 resumed attempt 1 to a pass');
    assert.equal(r.reworkPct, 20, 'only b2 needed a second attempt; a resume is not rework');
    assert.equal(r.problemsFoundPct, null);
    assert.equal(r.medianMinutes, 5.5);
    // Codex input includes cached tokens: b1 (1000-400 + 100*4) = 1000,
    // b2 3000 + 1000, b3 400, b4 200.
    assert.equal(r.weightedTokens, 5600);
    assert.equal(r.tokensRecordedJobs, 5);
    // 5600 of the month's 100000 weighted at $100, over 4 passed jobs with tokens.
    assert.equal(r.usdPerFinishedJob, 1.4);
    assert.equal(r.usdIsUpperBound, false);
    assert.equal(r.usdClamped, false);
    // Budget 20000 / 50% = 40000; (5600 / 5) / 40000 = 2.8%.
    assert.equal(r.weeklyPctPerJob, 2.8);
    assert.equal(r.enoughData, true);
  });
});

test('effort: blank effort is its own null row, and every model gets an "all" row', () => {
  const { body } = run();
  const nul = row(body, 'build', 'gpt-6-luna', null);
  assert.equal(nul.jobs, 1);
  const all = row(body, 'build', 'gpt-6-luna', 'all');
  assert.equal(all.jobs, 7);
  assert.equal(all.families, 6);
  assert.equal(all.firstTryPct, 83);
  assert.equal(all.reworkPct, 17);
  const order = group(body, 'build').rows.filter((r) => r.model === 'gpt-6-luna').map((r) => r.effort);
  assert.equal(order[0], 'all', '"all" row first for each model');
});

test('enoughData is false under 5 jobs', () => {
  const { body } = run();
  assert.equal(row(body, 'build', 'gpt-6-luna', null).enoughData, false);
  assert.equal(row(body, 'build', 'gpt-6-luna', 'high').enoughData, true);
});

test('review rows show problems found instead of a success rate', () => {
  withDb({}, (db) => {
    const { body } = run({ db });
    const r = row(body, 'review', 'claude-opus-5-5', 'high');
    assert.equal(r.jobs, 4, 'independent-reviewer, critic, document-fact-reviewer and reviewer');
    assert.equal(r.problemsFoundPct, 33, '1 fail of 3 verdicts; blocked has no verdict');
    assert.equal(r.firstTryPct, null);
    assert.equal(r.reworkPct, null);
    // Claude input excludes cache reads: r1 (1000 + 200*4)*5 = 9000, r2 20000.
    assert.equal(r.weightedTokens, 29000);
    // 29000 / 1000000 * $200 = $5.80 over 2 reviews with a verdict and tokens.
    assert.equal(r.usdPerFinishedJob, 2.9);
    assert.equal(r.weeklyPctPerJob, null, 'Claude seven_day is under 10 percent used');
  });
});

test('Gemini: effort from the model id, a row without tokens, dollars over jobs with tokens, upper bound', () => {
  const { body } = run();
  const high = row(body, 'explore', 'gemini-3.8-flash', 'high');
  const low = row(body, 'explore', 'gemini-3.8-flash', 'low');
  assert.ok(high && low, 'model id split into model and effort');
  assert.equal(high.jobs, 2);
  assert.equal(high.tokensRecordedJobs, 1, 'e2 has no tokens');
  // (3000 - 1000 + 100*4) * 0.5 = 1200; the month's logged Gemini total is 1900.
  assert.equal(high.weightedTokens, 1200);
  assert.equal(high.usdPerFinishedJob, 12.63);
  assert.equal(high.usdIsUpperBound, true);
  assert.equal(high.weeklyPctPerJob, null);
  assert.equal(low.usdPerFinishedJob, 7.36, 'a failed job with tokens still divides Gemini dollars');
  assert.equal(high.medianMinutes, 1.4);
});

test('a row with only total_tokens counts as tokens not recorded; notRecorded totals', () => {
  const { body } = run();
  const d = row(body, 'docs', 'claude-sonnet-5-5', null);
  assert.equal(d.tokensRecordedJobs, 0);
  assert.equal(d.weightedTokens, 0);
  assert.equal(d.usdPerFinishedJob, null);
  assert.deepEqual(body.helperJobs.notRecorded, { tokens: 9, effort: 2, duration: 1 });
  assert.ok(row(body, 'other', 'claude-haiku-4-5', 'low'), 'hygiene is other');
});

test('window: 7 days excludes older rows; the response echoes the window', () => {
  const { body } = run({ days: 7 });
  assert.equal(body.window.days, 7);
  assert.equal(body.window.to, new Date(NOW_MS).toISOString());
  assert.equal(body.window.from, new Date(NOW_MS - 7 * 86400000).toISOString());
  assert.equal(group(body, 'build').rows.some((r) => r.model === 'gpt-6-luna'), false);
  assert.ok(row(body, 'build', 'gpt-6-sol', 'high'));
});

test('privacy: all three hiding rules plus grouping; no section, dispatch id or notes text', () => {
  const { body } = run();
  assert.deepEqual(body.projects, ['alpha-app', 'Beta_App', 'gamma', 'old-project', HIDDEN_PROJECT_LABEL]);
  const text = JSON.stringify(body);
  for (const secret of [
    'acme-billing-tool', // CONFIDENTIAL_SUBSTRINGS ("billing")
    'Secret Client Co', // manifest neverProjects
    'secret_client_co', // same group as a manifest entry
    'SECRET-SECTION-TEXT',
    'SECRET-NOTE',
    'acme-secret-dispatch',
    'Build one', // a visible project's section text
  ]) {
    assert.ok(!text.includes(secret), `response must not contain ${secret}`);
  }
  // Work jobs still count in the totals, by model only.
  assert.equal(row(body, 'build', 'gpt-6-sol', 'high').jobs, 3);
});

test('privacy: the built-in fallback list hides projects even with an empty manifest', () => {
  const header = 'timestamp_utc,dispatch_id,attempt,project,section,role,model,effort,outcome';
  const lines = FALLBACK_NEVER_PROJECTS.map((p, i) => `2026-09-20T10:00:00Z,f${i},1,"${p}",x,executor,gpt-6-luna,high,pass`);
  const { body } = run({ text: [header, ...lines].join('\n'), never: loadNeverProjects('/nonexistent/manifest.json') });
  assert.deepEqual(body.projects, [HIDDEN_PROJECT_LABEL]);
  const text = JSON.stringify(body);
  for (const p of FALLBACK_NEVER_PROJECTS) assert.ok(!text.includes(p));
});

test('privacy: no name from the real manifest list appears in the response', () => {
  if (!fs.existsSync(MANIFEST_PATH)) return;
  const never = loadNeverProjects(MANIFEST_PATH);
  const header = 'timestamp_utc,dispatch_id,attempt,project,section,role,model,effort,outcome';
  const lines = never.map((p, i) => `2026-09-20T10:00:00Z,m${i},1,"${p.replace(/"/g, '""')}",x,executor,gpt-6-luna,high,pass`);
  const { body } = run({ text: [header, ...lines, '2026-09-20T10:00:00Z,v1,1,visible-thing,x,executor,gpt-6-luna,high,pass'].join('\n'), never });
  const text = JSON.stringify(body);
  for (const p of never) {
    assert.ok(isConfidentialText(p, never));
    assert.ok(!text.includes(JSON.stringify(p)), 'a manifest entry leaked into the response');
  }
  assert.ok(body.projects.includes('visible-thing'));
});

test('project filter: helper jobs only; work projects and unknown names are refused', () => {
  withDb({}, (db) => {
    const all = run({ db });
    const beta = run({ db, project: 'Beta_App' });
    assert.equal(beta.status, 200);
    assert.equal(row(beta.body, 'review', 'claude-opus-5-5', 'high').jobs, 2, 'both spellings of the project');
    assert.equal(group(beta.body, 'build'), undefined);
    assert.deepEqual(beta.body.chats, all.body.chats, 'chats ignore the project filter');
    assert.match(beta.body.chats.note, /project filter applies to helper jobs only/);
    assert.equal(run({ project: HIDDEN_PROJECT_LABEL }).status, 400);
    assert.equal(run({ project: 'acme-billing-tool' }).status, 400);
    const unknown = run({ project: 'nope' });
    assert.equal(unknown.status, 400);
    assert.deepEqual(unknown.body, { error: 'unknown project' });
  });
});

test('chats: logged helpers are not counted twice, unlogged subagents stay, Codex helper sessions excluded', () => {
  withDb({}, (db) => {
    const { body } = run({ db });
    const rows = body.chats.rows;
    const opus = rows.find((r) => r.provider === 'claude' && r.model === 'claude-opus-5-5');
    // parent-1: 25000 main + 200 from the unlogged subagent; the logged helper's 9000 is removed.
    assert.equal(opus.weightedTokens, 25200);
    assert.equal(opus.sessions, 1);
    assert.equal(opus.medianMinutes, 30);
    assert.equal(opus.usd, 5.04);
    assert.equal(opus.weeklyPct, null);
    // parent-2 keeps its own 500; its only subagent was a logged helper.
    const sonnet = rows.find((r) => r.provider === 'claude' && r.model === 'claude-sonnet-5');
    assert.equal(sonnet.weightedTokens, 500);
    const codex = rows.filter((r) => r.provider === 'codex');
    assert.equal(codex.length, 1, 'the codex exec helper session is excluded');
    assert.equal(codex[0].sessions, 1);
    assert.equal(codex[0].weightedTokens, 20000);
    assert.equal(codex[0].usd, 20);
    assert.equal(codex[0].weeklyPct, 50);
    assert.match(body.chats.note, /Antigravity reports no per-chat usage/);
  });
});

test('one month: helper jobs plus chats add up to the provider total, never more', () => {
  // Claude's month total equals every Claude event in the fixture.
  withDb({ claudeMonth: 54700 }, (db) => {
    const { body } = run({ db });
    let helperWeighted = 0;
    for (const g of body.helperJobs.groups) {
      for (const r of g.rows) if (r.effort !== 'all' && r.model.startsWith('claude-')) helperWeighted += r.weightedTokens;
    }
    const chatWeighted = body.chats.rows.filter((r) => r.provider === 'claude').reduce((s, r) => s + r.weightedTokens, 0);
    assert.equal(helperWeighted, 29000);
    assert.equal(chatWeighted, 25700);
    assert.equal(helperWeighted + chatWeighted, 54700, 'no double counting');
    const chatUsd = body.chats.rows.filter((r) => r.provider === 'claude').reduce((s, r) => s + r.usd, 0);
    const reviewUsd = row(body, 'review', 'claude-opus-5-5', 'high').usdPerFinishedJob * 2;
    assert.ok(Math.abs(chatUsd + reviewUsd - 200) < 0.02, `helper + chat dollars ${chatUsd + reviewUsd} equal the $200 plan`);
  });
});

test('helper share of a month is clamped at 100 percent and flagged', () => {
  // The database says Codex used less than the ledger's helpers did.
  withDb({ codexMonth: 1000 }, (db) => {
    const { body } = run({ db });
    const r = row(body, 'build', 'gpt-6-luna', 'high');
    assert.equal(r.usdClamped, true);
    // All logged Codex helper usage this month is 5800, so 5600 of it is at most 5600/5800 of $100.
    assert.ok(r.usdPerFinishedJob * 4 <= 100 * (5600 / 5800) + 0.01);
    const sol = row(body, 'build', 'gpt-6-sol', 'high');
    assert.ok(sol.usdPerFinishedJob <= 100 * (200 / 5800) + 0.01);
  });
});

test('prices are echoed with their source and the today-prices note', () => {
  const { body } = run({ prices: { ...PRICES, claude: 100, source: 'edited' } });
  assert.equal(body.prices.claude, 100);
  assert.equal(body.prices.source, 'edited');
  assert.equal(body.prices.currency, 'USD');
  assert.match(body.prices.note, /today's prices/);
});

test('a missing ledger still answers with empty helper jobs', () => {
  const { status, body } = computeResults({ ledgerText: null, neverProjects: [], prices: PRICES, db: null, config: CONFIG, days: 30, project: 'all', nowMs: NOW_MS });
  assert.equal(status, 200);
  assert.deepEqual(body.helperJobs.groups, []);
  assert.equal(body.helperJobs.ledgerAvailable, false);
  assert.deepEqual(body.chats.rows, []);
});
