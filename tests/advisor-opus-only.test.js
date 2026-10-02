// @ts-check
/**
 * Advisor under the 2026-10-01 "Opus 5.5 only" ruling: behavior tests.
 * - No Claude recommendation ever names Sonnet, Haiku, Fable or any Claude
 *   model other than Opus 5.5 (even with a hostile config ladder).
 * - Effort advice for light Opus 5.5 sessions run at high effort or above.
 * - Right-tool advice from the routing table's single constant.
 * - Codex advice uses the GPT-6 models.
 * - One-time re-classification of rows and weekly reports written by older rules.
 * - Per-provider weekly-limit share, null under 10 percent utilization.
 */
import test from 'node:test';
import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { extractFeatures } from '../collector/advisor/features.js';
import { classifySession, weightedIfAdvised } from '../collector/advisor/rules.js';
import { ROUTING_ROWS, CLAUDE_MODEL, isSmallerClaudeName } from '../collector/advisor/routing.js';
import {
  classifyNewSessions, ADVISOR_RULES_KEY, ADVISOR_RULES_VERSION,
} from '../collector/advisor/classify.js';
import {
  generateWeeklyReport, getAdvisorSummary, getWeeklyReport, savingsShareOfWeekly,
} from '../collector/advisor/weekly-report.js';
import { openDb, getMeta } from '../collector/lib/db.js';
import {
  sessionVerdict, guidanceRows, cleanModelName, moveOffClaude, opusWeight, opportunityTag,
} from '../dashboard/tabs/advisor.js';

const CONFIG = JSON.parse(fs.readFileSync(new URL('../config/config.json', import.meta.url), 'utf8'));

/** A config whose Claude ladder still names the retired smaller models. */
const HOSTILE_CONFIG = {
  ...CONFIG,
  modelLadders: { ...CONFIG.modelLadders, claude: { T1: 'claude-haiku-4-5', T2: 'claude-sonnet-5', T3: 'claude-fable-5-1' } },
};

const SMALLER_CLAUDE = /sonnet|haiku|fable/i;

/** Anything a recommendation carries that a person could read. */
function recommendationTexts(result) {
  const a = result.advice;
  return [
    result.recommendedModel, result.recommendation,
    a && a.model, a && a.label,
    ...result.reasons,
  ].filter(Boolean).map(String);
}

function features(over = {}) {
  return {
    turns: 4, output: 2000, input: 1000, cacheCreation: 0,
    toolCalls: 2, filesEdited: 1, subagentCount: 0, durationMin: 5,
    weightedUsed: 15000, actualModel: 'claude-opus-5-5', actualWeight: 5,
    heavyKeywords: false, lightKeywords: false, exploreKeywords: false,
    implementKeywords: false, judgmentKeywords: false,
    effort: null, firstPrompt: 'Do the thing', incomplete: false,
    ...over,
  };
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-opus-'));
}

function insertSession(db, sid, provider, over = {}) {
  db.prepare(
    `INSERT INTO sessions (session_id, provider, project, started_at, ended_at, turns,
        models_json, input, output, cache_read, cache_creation, tool_calls, files_edited,
        subagent_count, first_prompt)
     VALUES (?, ?, 'proj', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`
  ).run(
    sid, provider, over.started_at ?? '2026-09-29T17:00:00Z', over.ended_at ?? '2026-09-29T17:20:00Z',
    over.turns ?? 4, over.models_json ?? '{"claude-opus-5-5":2000}', over.input ?? 1000,
    over.output ?? 2000, over.tool_calls ?? 2, over.files_edited ?? 1, over.subagent_count ?? 0,
    over.first_prompt ?? null,
  );
}

function insertTurns(db, sid, provider, model, effort, n = 3) {
  const stmt = db.prepare(
    `INSERT INTO turn_metrics (provider, turn_id, session_id, project, model, effort, source, updated_at)
     VALUES (?, ?, ?, 'proj', ?, ?, 'test', '2026-09-29T17:00:00Z')`
  );
  for (let i = 0; i < n; i++) stmt.run(provider, `${sid}-t${i}-${effort}`, sid, model, effort);
}

// ---------- No smaller Claude model, ever ----------

test('no Claude recommendation names Sonnet, Haiku, Fable or a non-Opus Claude model (sweep, hostile ladder too)', () => {
  const efforts = [null, 'low', 'medium', 'high', 'xhigh', 'max'];
  const prompts = [null, 'Fix the typo in the header', 'Find where the config is loaded',
    'Implement the export button', 'Plan the migration', 'Work on the thing'];
  const shapes = [
    { turns: 2 }, { turns: 4, output: 2000, filesEdited: 0 }, { turns: 7, output: 9000, filesEdited: 3 },
    { turns: 12, output: 15000, filesEdited: 4 }, { turns: 30 }, { subagentCount: 2 }, { filesEdited: 9 },
  ];
  const actuals = ['claude-opus-5-5', 'claude-sonnet-5', 'claude-haiku-4-5-20251001', 'claude-fable-5-1', 'claude-opus-5'];
  let checked = 0;
  for (const config of [CONFIG, HOSTILE_CONFIG]) {
    for (const effort of efforts) {
      for (const firstPrompt of prompts) {
        for (const shape of shapes) {
          for (const actualModel of actuals) {
            const p = (firstPrompt || '').toLowerCase();
            const f = features({
              ...shape, effort, firstPrompt, actualModel,
              lightKeywords: /typo/.test(p), exploreKeywords: /find /.test(p),
              implementKeywords: /implement/.test(p), judgmentKeywords: /plan/.test(p),
              heavyKeywords: /implement|plan/.test(p),
            });
            const result = classifySession(f, config, 'claude');
            if (!result) continue;
            checked++;
            for (const text of recommendationTexts(result)) {
              assert.ok(!SMALLER_CLAUDE.test(text), `smaller Claude named: "${text}"`);
            }
            assert.ok(!isSmallerClaudeName(result.recommendedModel), result.recommendedModel);
            if (/claude|opus/i.test(result.recommendedModel)) {
              assert.strictEqual(result.recommendedModel, CLAUDE_MODEL);
            }
          }
        }
      }
    }
  }
  assert.ok(checked > 1000, `swept ${checked} cases`);
});

// ---------- Effort advice ----------

test('effort: a light Opus 5.5 session at xhigh gets "Opus 5.5 at medium effort"', () => {
  const f = features({ effort: 'xhigh' });
  const r = classifySession(f, CONFIG, 'claude');
  assert.ok(r && r.advice);
  assert.strictEqual(r.tier, 'T1');
  assert.strictEqual(r.advice.kind, 'effort');
  assert.strictEqual(r.advice.model, 'claude-opus-5-5');
  assert.strictEqual(r.advice.effort, 'medium');
  assert.strictEqual(r.advice.fromEffort, 'xhigh');
  assert.strictEqual(r.recommendation, 'claude-opus-5-5 · medium effort');
  assert.strictEqual(r.rightSized, false);
  // Effort savings are not measured, so nothing is claimed.
  assert.strictEqual(weightedIfAdvised(f, r, CONFIG, 'claude'), f.weightedUsed);
});

test('effort: high, max and ultra count; medium, low and not-recorded do not', () => {
  for (const effort of ['high', 'xhigh', 'max', 'ultra']) {
    assert.strictEqual(classifySession(features({ effort }), CONFIG, 'claude').advice.kind, 'effort', effort);
  }
  for (const effort of ['medium', 'low', null]) {
    assert.strictEqual(classifySession(features({ effort }), CONFIG, 'claude').advice, null, String(effort));
  }
});

test('effort: only light sessions get effort advice; moderate and heavy at max do not', () => {
  const moderate = classifySession(features({ turns: 12, output: 15000, filesEdited: 4, effort: 'max' }), CONFIG, 'claude');
  assert.strictEqual(moderate.tier, 'T2');
  assert.strictEqual(moderate.advice, null);
  const heavy = classifySession(features({ subagentCount: 3, effort: 'max' }), CONFIG, 'claude');
  assert.strictEqual(heavy.tier, 'T3');
  assert.strictEqual(heavy.advice, null);
});

test('effort: the session effort comes from the turns that dominated it', () => {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'usage.db'));
  insertSession(db, 's1', 'claude');
  insertTurns(db, 's1', 'claude', 'claude-opus-5-5', 'xhigh', 4);
  insertTurns(db, 's1', 'claude', 'claude-opus-5-5', 'medium', 1);
  classifyNewSessions(db, CONFIG, {});
  const row = db.prepare('SELECT recommended_model, weighted_used, weighted_if_adequate FROM advisor_sessions WHERE session_id = ?').get('s1');
  assert.strictEqual(row.recommended_model, 'claude-opus-5-5 · medium effort');
  assert.strictEqual(row.weighted_if_adequate, row.weighted_used);
  db.close();
});

// ---------- Right-tool advice (routing table) ----------

test('right tool: mechanical work goes to the routing table mechanical row and frees the Claude pool', () => {
  const f = features({ lightKeywords: true, firstPrompt: 'Fix the typo in the header', effort: 'xhigh' });
  const r = classifySession(f, CONFIG, 'claude');
  assert.strictEqual(r.advice.kind, 'tool');
  assert.strictEqual(r.advice.jobKind, 'mechanical');
  assert.strictEqual(r.advice.model, ROUTING_ROWS.mechanical.model);
  assert.strictEqual(r.advice.model, 'gemini-3.8-flash');
  assert.strictEqual(r.advice.label, 'Gemini 3.8 Flash (Low)');
  assert.strictEqual(r.advice.source, 'the routing table');
  assert.ok(r.reasons.some((t) => /routing table/.test(t) && /Gemini 3\.8 Flash/.test(t)));
  assert.strictEqual(weightedIfAdvised(f, r, CONFIG, 'claude'), 0);
});

test('right tool: exploration goes to Gemini 3.8 Flash (High)', () => {
  const f = features({ filesEdited: 0, exploreKeywords: true, firstPrompt: 'Find where the config is loaded' });
  const r = classifySession(f, CONFIG, 'claude');
  assert.strictEqual(r.advice.kind, 'tool');
  assert.strictEqual(r.advice.jobKind, 'exploration');
  assert.strictEqual(r.advice.label, ROUTING_ROWS.exploration.label);
  assert.strictEqual(r.advice.label, 'Gemini 3.8 Flash (High)');
});

test('right tool: implementation run from Claude stays on Opus 5.5 (routing table, 2026-10-02), so no "move to Luna" advice', () => {
  assert.strictEqual(ROUTING_ROWS.implementation.provider, 'claude');
  assert.strictEqual(ROUTING_ROWS.implementation.model, 'claude-opus-5-5');
  const f = features({ turns: 8, output: 9000, filesEdited: 3, implementKeywords: true, heavyKeywords: true, firstPrompt: 'Implement the export button', effort: 'xhigh' });
  const r = classifySession(f, CONFIG, 'claude');
  assert.strictEqual(r.tier, 'T2');
  assert.strictEqual(r.advice, null);
  assert.ok(!r.reasons.some((t) => /luna/i.test(t)));
});

test('right tool: if the implementation row named a non-Claude tool, the same session would cite it', () => {
  const rows = {
    ...ROUTING_ROWS,
    implementation: { job: 'Implementation', provider: 'codex', model: 'gpt-6-luna', label: 'gpt-6-luna \u00b7 high', effort: 'high', pool: 'Codex weekly pool' },
  };
  const f = features({ turns: 8, output: 9000, filesEdited: 3, implementKeywords: true, firstPrompt: 'Implement the export button' });
  const r = classifySession(f, CONFIG, 'claude', { routingRows: rows });
  assert.strictEqual(r.advice.kind, 'tool');
  assert.strictEqual(r.advice.model, 'gpt-6-luna');
  assert.ok(r.reasons.some((t) => /routing table/.test(t)));
});

test('right tool: when the implementation row points at Opus 5.5, a Claude session gets no tool advice', () => {
  const rows = {
    ...ROUTING_ROWS,
    implementation: { job: 'Implementation', provider: 'claude', model: 'claude-opus-5-5', label: 'Opus 5.5 · high', effort: 'high', pool: 'Claude weekly pool' },
  };
  const f = features({ turns: 8, output: 9000, filesEdited: 3, implementKeywords: true, firstPrompt: 'Implement the export button', effort: 'xhigh' });
  const r = classifySession(f, CONFIG, 'claude', { routingRows: rows });
  assert.strictEqual(r.advice, null);
  // A light one still gets effort advice instead.
  const light = classifySession(features({ implementKeywords: true, firstPrompt: 'Implement it', effort: 'xhigh' }), CONFIG, 'claude', { routingRows: rows });
  assert.strictEqual(light.advice.kind, 'effort');
});

test('right tool: judgment work, heavy work and unrecorded prompts never get tool advice', () => {
  const judgment = classifySession(features({ lightKeywords: true, judgmentKeywords: true, firstPrompt: 'Review the typo fix plan' }), CONFIG, 'claude');
  assert.ok(!judgment.advice || judgment.advice.kind !== 'tool');
  const heavy = classifySession(features({ subagentCount: 1, lightKeywords: true, firstPrompt: 'Fix the typo' }), CONFIG, 'claude');
  assert.strictEqual(heavy.advice, null);
  const noPrompt = classifySession(features({ lightKeywords: true, firstPrompt: null, incomplete: true }), CONFIG, 'claude');
  assert.strictEqual(noPrompt.advice, null);
});

test('features: real prompts set the job-kind signals', () => {
  const f = extractFeatures({ provider: 'claude', turns: 3, first_prompt: 'Find where the README links break', dominant_effort: 'XHigh' }, CONFIG);
  assert.strictEqual(f.exploreKeywords, true);
  assert.strictEqual(f.effort, 'xhigh');
  const g = extractFeatures({ provider: 'claude', turns: 3, first_prompt: 'Plan the results tab' }, CONFIG);
  assert.strictEqual(g.judgmentKeywords, true);
  assert.strictEqual(g.effort, null);
});

// ---------- Codex advice ----------

test('codex: a light gpt-6-astra session is pointed at gpt-6-luna; luna, sol, heavy and internal review are left alone', () => {
  const astra = classifySession(features({ actualModel: 'gpt-6-astra' }), CONFIG, 'codex');
  assert.strictEqual(astra.advice.kind, 'model');
  assert.strictEqual(astra.advice.model, 'gpt-6-luna');
  assert.ok(astra.reasons.some((t) => /routing table/.test(t)));
  const astraNext = classifySession(features({ actualModel: 'gpt-6.1-astra' }), CONFIG, 'codex');
  assert.strictEqual(astraNext.advice.model, 'gpt-6-luna');
  for (const actualModel of ['gpt-6-luna', 'gpt-6-sol', 'gpt-6.1-sol', 'codex-auto-review']) {
    assert.strictEqual(classifySession(features({ actualModel }), CONFIG, 'codex').advice, null, actualModel);
  }
  assert.strictEqual(classifySession(features({ actualModel: 'gpt-6-astra', turns: 40 }), CONFIG, 'codex').advice, null);
});

// ---------- Weekly report and API read path ----------

test('weekly report: wording, opportunities, routing, and no smaller-Claude advice even with legacy rows', () => {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'usage.db'));
  insertSession(db, 'light', 'claude', { first_prompt: 'Update the header text' });
  insertTurns(db, 'light', 'claude', 'claude-opus-5-5', 'xhigh');
  insertSession(db, 'typo', 'claude', { first_prompt: 'Fix the typo in the footer' });
  insertSession(db, 'astra', 'codex', { models_json: '{"gpt-6-astra":2000}', first_prompt: 'Rename a helper' });
  insertSession(db, 'heavy', 'claude', { turns: 40, output: 50000 });
  // A row written by the old rules.
  db.prepare(`INSERT INTO advisor_sessions VALUES ('light','claude-opus-5-5','T1','haiku','high',100,5,'["old"]','2026-09-29')`).run();

  const { report } = generateWeeklyReport(db, CONFIG, { weekStart: '2026-09-27', persist: false });
  assert.match(report.headline, /^4 sessions this week\. 3 could have used lower effort or a better-suited tool/);
  assert.doesNotMatch(report.headline, /lighter model/);
  assert.deepStrictEqual(report.totals.adviceCounts, { effort: 1, tool: 1, model: 1 });
  const byId = Object.fromEntries(report.opportunities.map((o) => [o.sessionId, o]));
  assert.strictEqual(byId.light.recommendedLabel, 'Opus 5.5 at medium effort');
  assert.strictEqual(byId.light.savingsWeighted, null);
  assert.strictEqual(byId.typo.recommendedModel, 'gemini-3.8-flash');
  assert.ok(byId.typo.savingsWeighted > 0);
  assert.strictEqual(byId.astra.recommendedModel, 'gpt-6-luna');
  for (const o of report.opportunities) assert.ok(!SMALLER_CLAUDE.test(JSON.stringify(o)), JSON.stringify(o));
  assert.strictEqual(report.routing.rows.implementation.model, ROUTING_ROWS.implementation.model);
  assert.strictEqual(report.routing.codexImplementation, 'gpt-6-luna');
  // persist:false wrote nothing.
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM advisor_weekly').get().n, 0);
  db.close();
});

test('API read path: stored reports from older rules are filtered and reworded', () => {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'usage.db'));
  const old = {
    weekStart: '2026-09-20', headline: '9 sessions this week. 3 could have used a lighter model.',
    topSessions: [{ recommended_model: 'haiku' }, { recommended_model: 'sonnet' }, { recommended_model: 'gpt-6-luna' }],
  };
  db.prepare('INSERT INTO advisor_weekly VALUES (?, ?)').run('2026-09-20', JSON.stringify(old));
  const got = /** @type {any} */ (getWeeklyReport(db, '2026-09-20'));
  assert.deepStrictEqual(got.topSessions, [{ recommended_model: 'gpt-6-luna' }]);
  assert.match(got.headline, /lower effort or a better-suited tool/);
  db.close();
});

test('API read path: getAdvisorSummary works on a read-only database and never names a smaller Claude model', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'usage.db');
  const db = openDb(file);
  const now = new Date().toISOString();
  insertSession(db, 'n1', 'claude', { started_at: now, ended_at: now, first_prompt: 'Fix the typo' });
  db.prepare(`INSERT INTO advisor_sessions VALUES ('n1','claude-opus-5-5','T1','haiku','high',100,5,'["old"]','2026-09-29')`).run();
  db.close();
  const ro = new DatabaseSync(file, { readOnly: true });
  const summary = getAdvisorSummary(ro, CONFIG, {});
  assert.ok(summary.currentWeek);
  assert.ok(summary.lastWeek);
  assert.ok(!SMALLER_CLAUDE.test(JSON.stringify(summary)), 'no smaller Claude anywhere in the summary');
  ro.close();
});

// ---------- One-time re-classification ----------

test('rules version: the first run re-classifies every stored row and weekly report, deletes nothing, and runs once', () => {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'usage.db'));
  insertSession(db, 'a', 'claude', { first_prompt: 'Update wording' });
  insertSession(db, 'b', 'claude', { turns: 12, output: 15000, files_edited: 4, first_prompt: 'Work on it' });
  insertSession(db, 'c', 'codex', { models_json: '{"gpt-6-astra":2000}', first_prompt: 'Rename' });
  const ins = db.prepare(`INSERT INTO advisor_sessions VALUES (?, 'm', ?, ?, 'high', 100, 5, '["old"]', '2026-09-29')`);
  ins.run('a', 'T1', 'haiku');
  ins.run('b', 'T2', 'sonnet');
  ins.run('c', 'T1', 'mini');
  db.prepare('INSERT INTO advisor_weekly VALUES (?, ?)').run('2026-09-27',
    JSON.stringify({ headline: '3 sessions this week. 2 could have used a lighter model.', topTimeFrames: [{ label: 'Mon 9 AM', shareOfWeek: 10 }] }));

  const res = classifyNewSessions(db, CONFIG, {});
  assert.strictEqual(res.migrated, true);
  assert.strictEqual(res.classified, 3);
  assert.strictEqual(res.weeklyRegenerated, 1);
  assert.strictEqual(getMeta(db, ADVISOR_RULES_KEY), ADVISOR_RULES_VERSION);

  const rows = db.prepare('SELECT session_id, recommended_model FROM advisor_sessions ORDER BY session_id').all();
  assert.strictEqual(rows.length, 3, 'no rows deleted');
  for (const r of rows) assert.ok(!/haiku|sonnet|fable|^mini$/.test(String(r.recommended_model)), String(r.recommended_model));
  assert.strictEqual(rows.find((r) => r.session_id === 'c').recommended_model, 'gpt-6-luna');

  const weekly = JSON.parse(String(db.prepare('SELECT report_json FROM advisor_weekly').get().report_json));
  assert.doesNotMatch(weekly.headline, /lighter model/);
  assert.deepStrictEqual(weekly.topTimeFrames, [{ label: 'Mon 9 AM', shareOfWeek: 10 }]);

  const again = classifyNewSessions(db, CONFIG, {});
  assert.strictEqual(again.migrated, undefined);
  assert.strictEqual(again.classified, 0);
  db.close();
});

// ---------- Weekly-limit share, per provider ----------

test('savings share: uses only that provider\'s own window from resets_at, and nothing under 10 percent', () => {
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'usage.db'));
  const captured = new Date('2026-10-02T12:00:00Z');
  const resets = new Date(captured.getTime() + 2 * 86400000); // window began 5 days before capture
  const snap = db.prepare('INSERT INTO limit_snapshots (provider, window_key, utilization, resets_at, captured_at) VALUES (?, ?, ?, ?, ?)');
  snap.run('claude', 'seven_day', 50, resets.toISOString(), captured.toISOString());
  snap.run('codex', 'primary', 5, resets.toISOString(), captured.toISOString());
  const hour = db.prepare('INSERT INTO hourly_rollups (day, hour, provider, tokens, weighted) VALUES (?, ?, ?, 0, ?)');
  const local = (/** @type {Date} */ d) => [`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, d.getHours()];
  const inWindow = new Date(captured.getTime() - 86400000);
  const beforeWindow = new Date(captured.getTime() - 6 * 86400000);
  hour.run(...local(inWindow), 'claude', 1000);
  hour.run(...local(beforeWindow), 'claude', 999999); // before the window start: ignored
  hour.run(...local(inWindow), 'codex', 777777); // another provider: ignored
  // 1000 weighted at 50% => budget 2000; 100 saved => 5%.
  assert.strictEqual(savingsShareOfWeekly(db, 'claude', 100, '2026-10-03T00:00:00Z'), 5);
  assert.strictEqual(savingsShareOfWeekly(db, 'codex', 100, '2026-10-03T00:00:00Z'), null, 'under 10% shows nothing');
  assert.strictEqual(savingsShareOfWeekly(db, 'claude', 0, '2026-10-03T00:00:00Z'), null);
  db.close();
});

// ---------- Advisor tab helpers ----------

test('tab: verdicts never surface a smaller Claude model and name effort and tool advice plainly', () => {
  assert.deepStrictEqual(sessionVerdict({ actual_model: 'claude-opus-5-5', recommended_model: 'haiku', right_sized: false }),
    { label: 'Well Matched', attr: 'right-sized', rec: null });
  assert.deepStrictEqual(sessionVerdict({ actual_model: 'claude-opus-5-5', recommended_model: 'claude-opus-5-5 · medium effort', right_sized: true }),
    { label: 'Lower Effort', attr: 'lighter', rec: 'Opus 5.5 at medium effort' });
  assert.deepStrictEqual(sessionVerdict({ actual_model: 'claude-opus-5-5', recommended_model: 'gemini-3.8-flash', right_sized: false }),
    { label: 'Better-Suited Tool', attr: 'lighter', rec: 'Gemini 3.8 Flash' });
  assert.strictEqual(sessionVerdict({ actual_model: 'gpt-6-luna', recommended_model: 'gpt-6-luna' }).label, 'Well Matched');
  assert.strictEqual(opportunityTag({ kind: 'effort' }), 'Lower Effort');
  assert.strictEqual(opportunityTag({ kind: 'tool' }), 'Better-Suited Tool');
  assert.strictEqual(cleanModelName('claude-opus-5-5'), 'Opus 5.5');
  assert.strictEqual(cleanModelName('gpt-6-luna'), 'GPT-6 Luna');
});

test('tab: guidance and calculator read the routing summary and config weights', () => {
  const rows = guidanceRows({ claudeModelLabel: 'Opus 5.5', rows: ROUTING_ROWS });
  assert.ok(rows.some((r) => r.tool === ROUTING_ROWS.implementation.label));
  assert.ok(rows.every((r) => !SMALLER_CLAUDE.test(`${r.job} ${r.tool} ${r.why}`)));
  const w = opusWeight({ claude: CONFIG.modelWeights.claude });
  assert.strictEqual(w, 5);
  const res = moveOffClaude(100000, w, ROUTING_ROWS.mechanical);
  assert.strictEqual(res.freed, 500000);
  assert.match(res.note, /Antigravity Gemini pool/);
});

// ---------- Review corrections: tighter tool-advice heuristics ----------

/** Classify a real (synthetic) prompt through extractFeatures, as the collector does. */
function fromPrompt(prompt, over = {}) {
  const f = extractFeatures({
    provider: 'claude', turns: 4, output: 2000, input: 1000, files_edited: 0, tool_calls: 3,
    models_json: '{"claude-opus-5-5":2000}', first_prompt: prompt, dominant_effort: 'xhigh', ...over,
  }, CONFIG);
  return classifySession(f, CONFIG, 'claude');
}

test('heuristics: transcript cleanup, church and education writing, and other prose never get tool advice', () => {
  for (const prompt of [
    'Clean up the transcript from my Plaud recording and fix the formatting',
    'Format the education recap for Sunday',
    'Fix the typo in the sermon manuscript',
    'Summarize this meeting into a short report for the team',
    'Find the quote in the church newsletter draft',
    'Rename the headings in the Bible study handout',
  ]) {
    const r = fromPrompt(prompt);
    assert.ok(!r.advice || r.advice.kind !== 'tool', `${prompt} -> ${JSON.stringify(r.advice)}`);
  }
});

test('heuristics: keywords match whole words, so "research" is not "search"', () => {
  const research = fromPrompt('Do some research on pricing pages');
  assert.ok(!research.advice || research.advice.kind !== 'tool');
  const search = fromPrompt('Search the repo for the config loader');
  assert.strictEqual(search.advice.kind, 'tool');
  assert.strictEqual(search.advice.jobKind, 'exploration');
  const important = extractFeatures({ provider: 'claude', turns: 3, first_prompt: 'This is important' }, CONFIG);
  assert.strictEqual(important.lightKeywords, false, '"important" is not "import"');
});

test('heuristics: debugging and failing tests never get tool advice', () => {
  for (const prompt of [
    'The tests are failing after the rename, find out why',
    'Debug the crash when I search',
    'Find the error in the build output',
    'Fix the typo that broke the build, tests fail',
  ]) {
    const r = fromPrompt(prompt);
    assert.ok(!r.advice || r.advice.kind !== 'tool', `${prompt} -> ${JSON.stringify(r.advice)}`);
  }
});

test('heuristics: sessions over 15 turns never get tool advice', () => {
  const short = fromPrompt('Find where the README links are defined', { turns: 15, output: 9000 });
  assert.strictEqual(short.advice && short.advice.kind, 'tool');
  const long = fromPrompt('Find where the README links are defined', { turns: 16, output: 9000 });
  assert.ok(!long.advice || long.advice.kind !== 'tool');
});

// ---------- Review corrections: migration failure, right_sized, history labels ----------

test('rules version: a failing migration is logged and tried only once per collector start', async () => {
  const { resetMigrationStateForTests } = await import('../collector/advisor/classify.js');
  resetMigrationStateForTests();
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'usage.db'));
  insertSession(db, 'a', 'claude', { first_prompt: 'Update wording' });
  db.exec('DROP TABLE advisor_weekly'); // makes the weekly-report step of the migration throw
  /** @type {string[]} */
  const logs = [];
  const log = (/** @type {string} */ level, /** @type {string} */ msg) => logs.push(`${level} ${msg}`);
  const first = classifyNewSessions(db, CONFIG, { log });
  assert.strictEqual(first.migrated, undefined);
  assert.strictEqual(logs.length, 1);
  assert.match(logs[0], /^warn advisor rules migration failed/);
  assert.strictEqual(getMeta(db, ADVISOR_RULES_KEY), null);
  // Next ingest round: no second attempt, ordinary classification still runs.
  const second = classifyNewSessions(db, CONFIG, { sessionIds: ['a'], log });
  assert.strictEqual(logs.length, 1, 'not retried in the same start');
  assert.strictEqual(second.classified, 1);
  resetMigrationStateForTests(); // a restart tries again
  db.exec('CREATE TABLE advisor_weekly (week_start TEXT PRIMARY KEY, report_json TEXT NOT NULL)');
  assert.strictEqual(classifyNewSessions(db, CONFIG, { log }).migrated, true);
  db.close();
});

test('/api/sessions: right_sized is false exactly when the session has advice (effort advice included)', async () => {
  const { startServer } = await import('../collector/lib/http-server.js');
  const dir = tmpDir();
  const db = openDb(path.join(dir, 'usage.db'));
  const now = new Date().toISOString();
  insertSession(db, 'effort', 'claude', { started_at: now, ended_at: now, first_prompt: 'Update the header text' });
  insertTurns(db, 'effort', 'claude', 'claude-opus-5-5', 'xhigh');
  insertSession(db, 'tool', 'claude', { started_at: now, ended_at: now, first_prompt: 'Fix the typo in the footer' });
  insertSession(db, 'fine', 'claude', { started_at: now, ended_at: now, first_prompt: 'Update the header text' });
  insertSession(db, 'luna', 'codex', { started_at: now, ended_at: now, models_json: '{"gpt-6-luna":2000}', first_prompt: 'Rename a helper' });
  classifyNewSessions(db, CONFIG, {});
  const server = await startServer({ config: { ...CONFIG, port: 0 }, db, getStatus: () => ({}) });
  try {
    const port = /** @type {any} */ (server.address()).port;
    const body = await (await fetch(`http://127.0.0.1:${port}/api/sessions?days=1&limit=50`)).json();
    const byId = Object.fromEntries(body.sessions.map((s) => [s.session_id, s.advisor]));
    assert.strictEqual(byId.effort.right_sized, false);
    assert.strictEqual(byId.tool.right_sized, false);
    assert.strictEqual(byId.fine.right_sized, true);
    assert.strictEqual(byId.luna.right_sized, true);
  } finally {
    server.close();
    db.close();
  }
});

test('history tab: verdict tags use the Advisor labels', async () => {
  const { advisorTagLabel } = await import('../dashboard/tabs/history.js');
  assert.strictEqual(advisorTagLabel({ right_sized: true, recommended_model: 'claude-opus-5-5' }), 'Right-Sized');
  assert.strictEqual(advisorTagLabel({ right_sized: false, recommended_model: 'claude-opus-5-5 \u00b7 medium effort' }), 'Lower Effort');
  assert.strictEqual(advisorTagLabel({ right_sized: false, recommended_model: 'gemini-3.8-flash' }), 'Better-Suited Tool');
});

test('tab: the Claude implementation row is shown as staying on Claude, not as a pool move', () => {
  const rows = guidanceRows({ claudeModelLabel: 'Opus 5.5', rows: ROUTING_ROWS });
  const impl = rows.find((r) => r.tool === ROUTING_ROWS.implementation.label);
  assert.ok(impl);
  assert.match(impl.why, /Stays on Claude/);
});
