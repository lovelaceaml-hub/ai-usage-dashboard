// Behavior tests for the Results data (collector/results/*): one test per
// plan Definition and coordinator ruling, driven by the synthetic fixture
// ledger in tests/fixtures/results/. Every project name here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeResults, ledgerRowWeighted, weeklyBudget, monthElapsedFraction } from '../collector/results/compute.js';
import { readLedgerText, mapRoleToJobType, mapOutcome, familyId, parseLedgerCsv } from '../collector/results/ledger.js';
import {
  insertEvent,
  ledgerText,
  makeTempDb,
  MODEL_WEIGHTS,
  NOW_MS,
} from './fixtures/results/fixture.mjs';

const PRICES = { currency: 'USD', claude: 200, codex: 100, antigravity: 19.99, source: 'default' };
const CONFIG = { modelWeights: MODEL_WEIGHTS };

function run({ db = null, days = 30, project = 'all', text = ledgerText(), prices = PRICES } = {}) {
  return computeResults({ ledgerText: text, prices, db, config: CONFIG, days, project, nowMs: NOW_MS });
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
    // b1's thread is a database session whose own usage (also 1000) is used.
    // The other 11800 of September's Codex helper usage is known only from the
    // ledger, so the month's whole use is 100000 + 11800. 5600 of it at $100,
    // over 4 passed jobs with tokens.
    assert.equal(r.usdPerFinishedJob, 1.25);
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
    // Claude helpers use their own subagent usage from the database (C2):
    // r2 is the only subagent of its session, so it gets the database's 20000,
    // not the ledger's inflated 35200. r1 shares its session with an unlogged
    // subagent, so it gets at most its ledger figure (9000) as an upper bound.
    assert.equal(r.weightedTokens, 29000);
    // 29000 of the month's 1000000 + 1400 (ledger-only r5) at $200, over 2 verdicts.
    assert.equal(r.usdPerFinishedJob, 2.9);
    assert.equal(r.usdIsUpperBound, true, 'r1 split is not exact');
    assert.equal(r.weeklyPctPerJob, null, 'Claude seven_day is under 10 percent used');
  });
});

test('Claude helpers: database usage when matched, ledger figure flagged as upper bound when not', () => {
  const noDb = run();
  assert.equal(row(noDb.body, 'review', 'claude-opus-5-5', 'high').weightedTokens, 9000 + 35200, 'ledger figures without a database');
  assert.equal(row(noDb.body, 'review', 'claude-opus-5-5', 'high').usdIsUpperBound, true);
  withDb({}, (db) => {
    const { body } = run({ db, project: 'Beta_App' });
    assert.equal(row(body, 'review', 'claude-opus-5-5', 'high').weightedTokens, 29000);
    const unmatched = row(run({ db }).body, 'review', 'claude-sonnet-5', 'high');
    assert.equal(unmatched.weightedTokens, 1400, 'r5 has no parent session in the database');
    assert.equal(unmatched.usdIsUpperBound, true);
  });
});

test('Codex helper whose thread is a database session uses that session\'s usage', () => {
  withDb({}, (db) => {
    const text = ledgerText().replace(/(2026-09-10T10:10:00Z,b1,1,alpha-app,Build one,executor,gpt-6-luna,high,(?:[^,]*,){5}01a0aaaa-0000-7000-8000-000000000001,,600,)1000,400,100,1100/, '$1' + '9000,0,900,9900');
    const { body } = computeResults({ ledgerText: text, prices: PRICES, db, config: CONFIG, days: 30, project: 'all', nowMs: NOW_MS });
    // The ledger now claims 9000 + 900*4 = 12600 for b1; the database session holds 1000.
    assert.equal(row(body, 'build', 'gpt-6-luna', 'high').weightedTokens, 5600);
  });
});

test('Codex resumes on one thread report cumulative tokens: each row counts only what it adds', () => {
  const { body } = run();
  const r = row(body, 'build', 'gpt-6-astra', 'high');
  // c1 1400, c1-r1 cumulative 4200 (adds 2800), c1-r2 attempt 2 cumulative 7000 (adds 2800).
  assert.equal(r.jobs, 2);
  assert.equal(r.families, 1);
  assert.equal(r.weightedTokens, 7000);
  assert.equal(r.firstTryPct, 100, 'the resume finished attempt 1 with a pass');
  assert.equal(r.reworkPct, 100, 'attempt 2 is rework');
  assert.equal(r.medianMinutes, 5, 'durations still add up within a job');
});

test('token shapes: Codex and Gemini cached input', () => {
  const g = (o) => ledgerRowWeighted(o, 'antigravity', 1);
  // agy: input already excludes cache reads, total = input + output.
  assert.equal(g({ input_tokens: '3000', cached_input_tokens: '1000', output_tokens: '100', total_tokens: '3100' }), 3400);
  // total = input + cached + output: input is already uncached.
  assert.equal(g({ input_tokens: '1000', cached_input_tokens: '500', output_tokens: '100', total_tokens: '1600' }), 1400);
  // no total to tell: cached is taken as part of input.
  assert.equal(g({ input_tokens: '1000', cached_input_tokens: '500', output_tokens: '100', total_tokens: '' }), 900);
  // Codex: total = input + output with input including cached.
  assert.equal(ledgerRowWeighted({ input_tokens: '1000', cached_input_tokens: '400', output_tokens: '100', total_tokens: '1100' }, 'codex', 1), 1000);
  assert.equal(ledgerRowWeighted({ input_tokens: '1000', cached_input_tokens: '5000', output_tokens: '100', total_tokens: '6100' }, 'claude', 1), 1400);
  assert.equal(ledgerRowWeighted({ input_tokens: '', output_tokens: '', total_tokens: '5000' }, 'claude', 1), null);
});

test('Gemini: effort from the model id, a row without tokens, dollars over jobs with tokens, upper bound', () => {
  const { body } = run();
  const high = row(body, 'explore', 'gemini-3.8-flash', 'high');
  const low = row(body, 'explore', 'gemini-3.8-flash', 'low');
  assert.ok(high && low, 'model id split into model and effort');
  assert.equal(high.jobs, 2);
  assert.equal(high.tokensRecordedJobs, 1, 'e2 has no tokens');
  // agy input excludes cache reads: (3000 + 100*4) * 0.5 = 1700. The month's
  // logged Gemini total is 1700 + 700 + 700 = 3100.
  assert.equal(high.weightedTokens, 1700);
  assert.equal(high.usdPerFinishedJob, 10.96);
  assert.equal(high.usdIsUpperBound, true);
  assert.equal(high.weeklyPctPerJob, null);
  assert.equal(low.weightedTokens, 1400);
  assert.equal(low.tokensRecordedJobs, 2);
  assert.equal(low.usdPerFinishedJob, 4.51, 'a failed job with tokens still divides Gemini dollars');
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

test('projects: nothing is hidden (Anthony, 2026-10-02); spellings group; no section, dispatch id or notes text', () => {
  const { body } = run();
  assert.deepEqual(body.projects, ['acme-billing-tool', 'alpha-app', 'Beta_App', 'gamma', 'old-project', 'Secret Client Co']);
  const text = JSON.stringify(body);
  for (const secret of ['SECRET-SECTION-TEXT', 'SECRET-NOTE', 'acme-secret-dispatch', 'Build one']) {
    assert.ok(!text.includes(secret), `response must not contain ${secret}`);
  }
  assert.ok(!text.includes('secret_client_co'), 'a second spelling groups under the first');
  assert.equal(row(body, 'build', 'gpt-6-sol', 'high').jobs, 3);
});

test('project filter: helper jobs only; every listed project is accepted, unknown names are refused', () => {
  withDb({}, (db) => {
    const all = run({ db });
    const beta = run({ db, project: 'Beta_App' });
    assert.equal(beta.status, 200);
    assert.equal(row(beta.body, 'review', 'claude-opus-5-5', 'high').jobs, 2, 'both spellings of the project');
    assert.equal(group(beta.body, 'build'), undefined);
    assert.deepEqual(beta.body.chats, all.body.chats, 'chats ignore the project filter');
    assert.match(beta.body.chats.note, /project filter applies to helper jobs only/);
    assert.equal(run({ project: 'acme-billing-tool' }).status, 200);
    assert.equal(run({ project: 'Secret Client Co' }).status, 200);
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
    // 25200 of (1000000 + 1400 ledger-only helper usage) at $200.
    assert.equal(opus.usd, 5.03);
    assert.equal(opus.weeklyPct, null);
    // parent-2 keeps its own 500; its only subagent was a logged helper.
    const sonnet = rows.find((r) => r.provider === 'claude' && r.model === 'claude-sonnet-5');
    assert.equal(sonnet.weightedTokens, 500);
    const codex = rows.filter((r) => r.provider === 'codex');
    assert.equal(codex.length, 1, 'the codex exec helper session is excluded');
    assert.equal(codex[0].sessions, 1);
    assert.equal(codex[0].weightedTokens, 20000);
    // 20000 of (100000 + 11800 ledger-only helper usage) at $100.
    assert.equal(codex[0].usd, 17.89);
    // 50% of a week's budget spread over the 30-day window: a per-week average.
    assert.equal(codex[0].weeklyPct, 11.67);
    assert.match(body.chats.note, /Antigravity reports no per-chat usage/);
  });
});

test('one month: helper jobs plus chats add up to the provider total, never more', () => {
  // Claude's month total equals every Claude event in the fixture.
  withDb({ claudeMonth: 54700 }, (db) => {
    const { body, debug } = computeResults({ ledgerText: ledgerText(), prices: PRICES, db, config: CONFIG, days: 30, project: 'all', nowMs: NOW_MS, debug: true });
    let helperWeighted = 0;
    for (const g of body.helperJobs.groups) {
      for (const r of g.rows) if (r.effort !== 'all' && r.model.startsWith('claude-')) helperWeighted += r.weightedTokens;
    }
    const chatWeighted = body.chats.rows.filter((r) => r.provider === 'claude').reduce((s, r) => s + r.weightedTokens, 0);
    // Database-matched helpers 29000 plus ledger-only r5 1400.
    assert.equal(helperWeighted, 30400);
    assert.equal(chatWeighted, 25700);
    assert.equal(helperWeighted - 1400 + chatWeighted, 54700, 'no double counting against the database');
    const sep = debug.months['claude|2026-09'];
    assert.ok(sep.helpers + sep.chats <= 200 + 1e-9, `September Claude helpers + chats ${sep.helpers + sep.chats} stay within $200`);
    assert.ok(sep.helpers + sep.chats > 199.9, 'and use the whole month');
  });
});

test('current month price is prorated by the share of the month gone', () => {
  const nowMs = new Date(2026, 9, 2, 12, 0, 0).getTime(); // October 2, noon local
  const fraction = monthElapsedFraction('2026-10', nowMs);
  assert.ok(Math.abs(fraction - 1.5 / 31) < 1e-9);
  assert.equal(monthElapsedFraction('2026-09', nowMs), 1);
  const t = makeTempDb({ seed: false });
  try {
    t.db.prepare(`INSERT INTO daily_rollups (day, provider, model, project, weighted) VALUES ('2026-10-01', 'claude', 'm', 'p', 5000)`).run();
    insertEvent(t.db, { id: 'oct-1', provider: 'claude', session: 'oct-chat', model: 'claude-opus-5-5', ts: new Date(2026, 9, 1, 15).toISOString(), input: 1000 });
    const text = 'timestamp_utc,dispatch_id,attempt,project,role,model,effort,thread_id,input_tokens,output_tokens,total_tokens,outcome\n' +
      `${new Date(2026, 9, 1, 16).toISOString()},q1,1,p,independent-reviewer,claude-sonnet-5,high,a4444444444444444,1000,100,1100,pass\n`;
    const { debug } = computeResults({ ledgerText: text, prices: PRICES, db: t.db, config: CONFIG, days: 7, project: 'all', nowMs, debug: true });
    const oct = debug.months['claude|2026-10'];
    assert.ok(oct.helpers > 0 && oct.chats > 0);
    assert.ok(oct.helpers + oct.chats <= 200 * fraction + 1e-9, `${oct.helpers + oct.chats} within the prorated $${200 * fraction}`);
  } finally {
    t.cleanup();
  }
});

test('weekly budget: null when the latest reading is stale (its reset time has passed)', () => {
  const t = makeTempDb({ seed: false });
  try {
    const snap = t.db.prepare(`INSERT INTO limit_snapshots (provider, window_key, utilization, resets_at, captured_at) VALUES ('codex', 'primary', 50, ?, ?)`);
    insertEvent(t.db, { id: 'w1', provider: 'codex', session: 's', model: 'gpt-6-luna', ts: new Date(NOW_MS - 86400000).toISOString(), input: 1000 });
    snap.run(new Date(NOW_MS + 86400000).toISOString(), '2026-09-30T00:00:00Z');
    assert.equal(weeklyBudget(t.db, CONFIG, 'codex', NOW_MS), 2000);
    snap.run(new Date(NOW_MS - 3600000).toISOString(), '2026-09-30T01:00:00Z');
    assert.equal(weeklyBudget(t.db, CONFIG, 'codex', NOW_MS), null);
  } finally {
    t.cleanup();
  }
});

test('helper share of a month is clamped at 100 percent and flagged', () => {
  // The database month total (500 + 11800 ledger-only) is below the helpers' 12800.
  withDb({ codexMonth: 500 }, (db) => {
    const { body } = run({ db });
    const r = row(body, 'build', 'gpt-6-luna', 'high');
    assert.equal(r.usdClamped, true);
    // All logged Codex helper usage this month is 12800, so 5600 of it is at most 5600/12800 of $100.
    assert.ok(r.usdPerFinishedJob * 4 <= 100 * (5600 / 12800) + 0.01);
    const sol = row(body, 'build', 'gpt-6-sol', 'high');
    assert.ok(sol.usdPerFinishedJob <= 100 * (200 / 12800) + 0.01);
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
  const { status, body } = computeResults({ ledgerText: null, prices: PRICES, db: null, config: CONFIG, days: 30, project: 'all', nowMs: NOW_MS });
  assert.equal(status, 200);
  assert.deepEqual(body.helperJobs.groups, []);
  assert.equal(body.helperJobs.ledgerAvailable, false);
  assert.deepEqual(body.chats.rows, []);
});

test('a job whose rows use two providers charges each row to its own provider', () => {
  const text = 'timestamp_utc,dispatch_id,attempt,project,role,model,effort,thread_id,input_tokens,output_tokens,total_tokens,outcome\n' +
    '2026-09-15T10:00:00Z,mix,1,p,executor,claude-sonnet-5,high,,1000,100,1100,fail\n' +
    '2026-09-15T11:00:00Z,mix-resume,1,p,executor,gpt-6-luna,high,,2000,0,2000,pass\n';
  const { debug } = computeResults({ ledgerText: text, prices: PRICES, db: null, config: CONFIG, days: 30, project: 'all', nowMs: NOW_MS, debug: true });
  // With no database, each provider's ledger-only usage is the whole month: the full price each.
  assert.ok(Math.abs(debug.months['claude|2026-09'].helpers - 200) < 1e-9);
  assert.ok(Math.abs(debug.months['codex|2026-09'].helpers - 100) < 1e-9);
});

test('ledger: a row shifted one column (thread id in duration_s) is malformed, not misread', () => {
  const header = 'timestamp_utc,dispatch_id,attempt,project,section,role,model,effort,thread_id,duration_s,input_tokens,cached_input_tokens,output_tokens,total_tokens,outcome';
  const good = '2026-09-20T10:00:00Z,g1,1,alpha-app,x,executor,gpt-6-luna,high,thr-1,60,1000,0,100,1100,pass';
  const shifted = '2026-09-20T11:00:00Z,s1,1,alpha-app,x,executor,gpt-6-luna,high,,01a06462-0000-4000-8000-000000000000,44.4,694628,624128,18524,pass';
  const { jobs, malformed } = readLedgerText([header, good, shifted].join('\n'));
  assert.equal(malformed, 1);
  assert.equal(jobs.length, 1);
});

test('ledger: "not-recorded" effort counts as not recorded and "not-recorded" model is skipped', () => {
  const header = 'timestamp_utc,dispatch_id,attempt,project,section,role,model,effort,outcome';
  const lines = [
    '2026-09-20T10:00:00Z,n1,1,alpha-app,x,executor,claude-opus-5-5,not-recorded,pass',
    '2026-09-20T10:05:00Z,n2,1,alpha-app,x,executor,claude-opus-5-5,,pass',
    '2026-09-20T10:10:00Z,n3,1,alpha-app,x,executor,not-recorded,high,pass',
  ];
  const { body } = run({ text: [header, ...lines].join('\n') });
  const efforts = group(body, 'build').rows.filter((r) => r.model === 'claude-opus-5-5').map((r) => r.effort);
  assert.deepEqual(efforts.sort((a, b) => String(a).localeCompare(String(b))), ['all', null]);
  assert.equal(group(body, 'build').rows.some((r) => r.model === 'not-recorded'), false);
});

test('chats query streams idx_events_results: covering, no sort', () => {
  withDb({ seed: false }, (db) => {
    const plan = db.prepare(
      `EXPLAIN QUERY PLAN
       SELECT provider, session_id, model, is_subagent, substr(ts, 1, 13) AS h,
              SUM(input) AS i, SUM(output) AS o, SUM(cache_creation) AS c
         FROM usage_events INDEXED BY idx_events_results
        WHERE provider IN ('claude', 'codex') AND ts >= ? AND ts <= ?
        GROUP BY provider, session_id, model, is_subagent, h`
    ).all('2026-01-01T00:00:00.000Z', '2026-12-31T00:00:00.000Z').map((r) => String(r.detail));
    assert.ok(plan.some((d) => d.includes('COVERING INDEX idx_events_results')), plan.join(' | '));
    assert.ok(!plan.some((d) => d.includes('TEMP B-TREE')), plan.join(' | '));
    assert.match(fs.readFileSync(new URL('../collector/results/compute.js', import.meta.url), 'utf8'), /FROM usage_events INDEXED BY idx_events_results/);
  });
});
