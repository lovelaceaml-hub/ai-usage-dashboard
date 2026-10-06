// @ts-check
import test from 'node:test';
import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { extractFeatures, modelWeight } from '../collector/advisor/features.js';
import { classifySession } from '../collector/advisor/rules.js';
import {
  accumulateEnrichment, extractUserPrompt, serializeMeta,
} from '../collector/providers/claude.js';
import { openDb, applyEnrichment } from '../collector/lib/db.js';
import { classifyNewSessions } from '../collector/advisor/classify.js';

const MOCK_CONFIG = {
  modelWeights: {
    claude: { 'claude-opus-5-5': 5.0, opus: 5.0, fable: 5.0, sonnet: 1.0, haiku: 0.25, default: 1.0 },
    codex: { 'gpt-6-astra': 1.0, 'gpt-6.1-sol': 1.0, 'gpt-6-sol': 1.0, 'gpt-6-luna': 1.0, mini: 0.25, default: 1.0 },
    gemini: { 'gemini-3.8-flash': 0.5, flash: 0.5, pro: 1.0, default: 1.0 },
  },
  modelLadders: {
    claude: { T1: 'claude-opus-5-5', T2: 'claude-opus-5-5', T3: 'claude-opus-5-5' },
    codex: { T1: 'gpt-6-luna', T2: 'gpt-6.1-sol', T3: 'gpt-6-astra' },
    gemini: { T1: 'gemini-3.8-flash', T2: 'gemini-3.8-flash', T3: 'gemini-3.8-flash' },
  },
};

/** Open a throwaway on-disk DB (node:sqlite has no shared in-memory across handles). */
function tmpDb() {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-test-')), 'usage.db');
  return openDb(p);
}

/** Minimal sessions-table row insert for enrichment/classify tests. */
function insertSession(db, sid, provider, extra = {}) {
  db.prepare(
    `INSERT INTO sessions (session_id, provider, project, started_at, ended_at, turns,
        models_json, input, output, cache_read, cache_creation)
     VALUES (?, ?, 'proj', '2026-07-15T10:00:00Z', '2026-07-15T10:30:00Z', ?, ?, ?, ?, 0, 0)`
  ).run(sid, provider, extra.turns ?? 4, extra.models_json ?? '{"claude-sonnet-4":1000}',
        extra.input ?? 100, extra.output ?? 1000);
}

// ========== features.js tests ==========

test('extractFeatures: basic session', () => {
  const session = {
    provider: 'claude',
    turns: 10,
    input: 5000,
    output: 8000,
    cache_creation: 100,
    tool_calls: 3,
    files_edited: 2,
    subagent_count: 0,
    models_json: '{"claude-sonnet-4-20260514": 8000}',
    started_at: '2026-07-15T10:00:00Z',
    ended_at: '2026-07-15T10:30:00Z',
    first_prompt: 'Fix the typo in the readme',
  };

  const f = extractFeatures(session, MOCK_CONFIG);
  assert.strictEqual(f.turns, 10);
  assert.strictEqual(f.output, 8000);
  assert.strictEqual(f.input, 5000);
  assert.strictEqual(f.filesEdited, 2);
  assert.strictEqual(f.subagentCount, 0);
  assert.strictEqual(f.durationMin, 30);
  assert.ok(f.actualModel.includes('sonnet'));
  assert.strictEqual(f.lightKeywords, true, 'should match "typo" as light keyword');
  assert.strictEqual(f.heavyKeywords, false);
});

test('extractFeatures: heavy keyword detection', () => {
  const session = {
    provider: 'claude',
    turns: 5,
    input: 1000,
    output: 2000,
    models_json: '{"claude-opus-4": 2000}',
    first_prompt: 'Refactor the entire authentication module',
  };

  const f = extractFeatures(session, MOCK_CONFIG);
  assert.strictEqual(f.heavyKeywords, true, '"refactor" is a heavy keyword');
  assert.strictEqual(f.lightKeywords, false);
});

test('extractFeatures: weighted tokens calculation', () => {
  const session = {
    provider: 'claude',
    turns: 3,
    input: 1000,
    output: 500,
    cache_creation: 100,
    models_json: '{"claude-opus-4": 500}',
  };

  const f = extractFeatures(session, MOCK_CONFIG);
  // opus weight = 5.0
  // weighted = (1000 + 500*4 + 100) * 5.0 = (1000 + 2000 + 100) * 5 = 3100 * 5 = 15500
  assert.strictEqual(f.weightedUsed, 15500);
  assert.strictEqual(f.actualWeight, 5.0);
});

test('modelWeight: resolves by substring match', () => {
  assert.strictEqual(modelWeight(MOCK_CONFIG, 'claude', 'claude-sonnet-4'), 1.0);
  assert.strictEqual(modelWeight(MOCK_CONFIG, 'claude', 'claude-opus-4'), 5.0);
  assert.strictEqual(modelWeight(MOCK_CONFIG, 'claude', 'claude-haiku-3.5'), 0.25);
  assert.strictEqual(modelWeight(MOCK_CONFIG, 'claude', 'unknown-model'), 1.0); // default
  assert.strictEqual(modelWeight(MOCK_CONFIG, 'codex', 'gpt-4.1-mini'), 0.25);
});

// ========== rules.js tests ==========

test('classifySession: T3 for subagent sessions', () => {
  const features = {
    turns: 10, output: 5000, input: 3000, cacheCreation: 0,
    toolCalls: 5, filesEdited: 3, subagentCount: 2, durationMin: 30,
    weightedUsed: 10000, actualModel: 'claude-opus-4', actualWeight: 5.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: 'Build a dashboard',
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.ok(result);
  assert.strictEqual(result.tier, 'T3');
  assert.ok(result.reasons[0].includes('subagent'));
  assert.strictEqual(result.recommendedModel, 'claude-opus-5-5');
  assert.strictEqual(result.advice, null);
});

test('classifySession: T3 for many turns', () => {
  const features = {
    turns: 30, output: 15000, input: 8000, cacheCreation: 0,
    toolCalls: 20, filesEdited: 5, subagentCount: 0, durationMin: 60,
    weightedUsed: 20000, actualModel: 'claude-sonnet-4', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: 'Work on the thing',
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.ok(result);
  assert.strictEqual(result.tier, 'T3');
  assert.ok(result.reasons[0].includes('30 turns'));
});

test('classifySession: T3 for many files', () => {
  const features = {
    turns: 10, output: 8000, input: 5000, cacheCreation: 0,
    toolCalls: 8, filesEdited: 10, subagentCount: 0, durationMin: 20,
    weightedUsed: 10000, actualModel: 'claude-sonnet-4', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: null,
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.ok(result);
  assert.strictEqual(result.tier, 'T3');
});

test('classifySession: T1 for short, simple sessions', () => {
  const features = {
    turns: 3, output: 2000, input: 1000, cacheCreation: 0,
    toolCalls: 1, filesEdited: 1, subagentCount: 0, durationMin: 5,
    weightedUsed: 3000, actualModel: 'claude-sonnet-4', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: 'Fix this thing',
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.ok(result);
  assert.strictEqual(result.tier, 'T1');
  // No effort recorded and no job-kind signal: no advice, and never a smaller Claude model.
  assert.strictEqual(result.recommendedModel, 'claude-opus-5-5');
  assert.strictEqual(result.advice, null);
});

test('classifySession: T1 for light keyword sessions', () => {
  const features = {
    turns: 6, output: 3000, input: 2000, cacheCreation: 0,
    toolCalls: 2, filesEdited: 3, subagentCount: 0, durationMin: 10,
    weightedUsed: 5000, actualModel: 'claude-sonnet-4', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: true, firstPrompt: 'Fix the typo in header',
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.ok(result);
  assert.strictEqual(result.tier, 'T1');
});

test('classifySession: T2 for moderate sessions', () => {
  const features = {
    turns: 12, output: 10000, input: 6000, cacheCreation: 0,
    toolCalls: 5, filesEdited: 4, subagentCount: 0, durationMin: 25,
    weightedUsed: 15000, actualModel: 'claude-sonnet-4', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: 'Update the form handler',
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.ok(result);
  assert.strictEqual(result.tier, 'T2');
  assert.strictEqual(result.recommendedModel, 'claude-opus-5-5');
});

test('classifySession: null for sessions with < 2 turns', () => {
  const features = {
    turns: 1, output: 100, input: 50, cacheCreation: 0,
    toolCalls: 0, filesEdited: 0, subagentCount: 0, durationMin: 1,
    weightedUsed: 150, actualModel: 'claude-sonnet-4', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: null,
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.strictEqual(result, null);
});

test('classifySession: codex provider uses codex ladder', () => {
  const features = {
    turns: 3, output: 2000, input: 1000, cacheCreation: 0,
    toolCalls: 1, filesEdited: 1, subagentCount: 0, durationMin: 5,
    weightedUsed: 3000, actualModel: 'gpt-6-astra', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: 'Rename a variable',
  };
  const result = classifySession(features, MOCK_CONFIG, 'codex');
  assert.ok(result);
  assert.strictEqual(result.tier, 'T1');
  assert.strictEqual(result.recommendedModel, 'gpt-6-luna');
  assert.strictEqual(result.advice.kind, 'model');
});

test('classifySession: incomplete record forces low confidence + reason', () => {
  const features = {
    turns: 10, output: 8000, input: 4000, cacheCreation: 0,
    toolCalls: 0, filesEdited: 0, subagentCount: 0, durationMin: 20,
    weightedUsed: 12000, actualModel: 'claude-sonnet-4', actualWeight: 1.0,
    heavyKeywords: false, lightKeywords: false, firstPrompt: null, incomplete: true,
  };
  const result = classifySession(features, MOCK_CONFIG, 'claude');
  assert.ok(result);
  assert.strictEqual(result.confidence, 'low');
  assert.ok(result.reasons.some((r) => /weren't fully recorded/.test(r)));
});

test('extractFeatures: a session with no enrichment signal is incomplete', () => {
  // No prompt, no tools, no files, no subagents -> judged on thin data.
  const bare = extractFeatures({ provider: 'claude', turns: 5, output: 100, first_prompt: null }, MOCK_CONFIG);
  assert.strictEqual(bare.incomplete, true);
  // Codex too (it carries no enrichment).
  const codex = extractFeatures({ provider: 'codex', turns: 5, output: 100, first_prompt: null }, MOCK_CONFIG);
  assert.strictEqual(codex.incomplete, true);
  // Any enrichment signal clears it.
  const enriched = extractFeatures({ provider: 'claude', turns: 5, output: 100, first_prompt: 'do X', tool_calls: 4 }, MOCK_CONFIG);
  assert.strictEqual(enriched.incomplete, false);
});

// ========== enrichment (claude.js accumulate/extract) ==========

test('accumulateEnrichment: counts tool_use, collects edited files', () => {
  const meta = {};
  const line = {
    type: 'assistant',
    message: { content: [
      { type: 'text', text: 'ok' },
      { type: 'tool_use', name: 'Write', input: { file_path: '/a/x.js' } },
      { type: 'tool_use', name: 'Edit', input: { file_path: '/a/x.js' } },     // same file
      { type: 'tool_use', name: 'NotebookEdit', input: { notebook_path: '/a/n.ipynb' } },
      { type: 'tool_use', name: 'Bash', input: { command: 'ls' } },            // not an edit
    ] },
  };
  accumulateEnrichment(meta, line, { sessionId: 's1', isSubagent: false, agentId: null });
  const out = serializeMeta(meta).s1;
  assert.strictEqual(out.toolCalls, 4);
  assert.deepStrictEqual([...out.files].sort(), ['/a/n.ipynb', '/a/x.js']); // deduped
});

test('accumulateEnrichment: subagent lines add distinct subagent ids, not first prompts', () => {
  const meta = {};
  accumulateEnrichment(meta, { type: 'user', message: { content: 'delegated task' }, timestamp: '2026-07-15T10:05:00Z' },
    { sessionId: 's1', isSubagent: true, agentId: 'agent-1.jsonl' });
  accumulateEnrichment(meta, { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } },
    { sessionId: 's1', isSubagent: true, agentId: 'agent-1.jsonl' });
  const out = serializeMeta(meta).s1;
  assert.deepStrictEqual(out.subagentIds, ['agent-1.jsonl']);
  assert.strictEqual(out.firstPrompt, null, 'subagent prompt must not become the first prompt');
});

test('accumulateEnrichment: earliest top-level user prompt wins', () => {
  const meta = {};
  accumulateEnrichment(meta, { type: 'user', message: { content: 'second' }, timestamp: '2026-07-15T11:00:00Z' },
    { sessionId: 's1', isSubagent: false, agentId: null });
  accumulateEnrichment(meta, { type: 'user', message: { content: 'first' }, timestamp: '2026-07-15T10:00:00Z' },
    { sessionId: 's1', isSubagent: false, agentId: null });
  assert.strictEqual(serializeMeta(meta).s1.firstPrompt, 'first');
});

test('extractUserPrompt: strips system-reminder and command wrappers', () => {
  assert.strictEqual(
    extractUserPrompt({ message: { content: '<system-reminder>noise</system-reminder>Fix the bug' } }),
    'Fix the bug'
  );
  // tool_result-only user line yields no prompt.
  assert.strictEqual(
    extractUserPrompt({ message: { content: [{ type: 'tool_result', content: 'x' }] } }),
    null
  );
  // text block arrays are joined.
  assert.strictEqual(
    extractUserPrompt({ message: { content: [{ type: 'text', text: 'hello world' }] } }),
    'hello world'
  );
});

// ========== applyEnrichment (db.js) ==========

test('applyEnrichment: distinct counts, additive tool_calls, first prompt once', () => {
  const db = tmpDb();
  insertSession(db, 's1', 'claude');

  applyEnrichment(db, { s1: { toolCalls: 3, files: ['/a.js', '/b.js'], subagentIds: ['agent-1'], firstPrompt: 'do the thing' } });
  let r = db.prepare('SELECT tool_calls, files_edited, subagent_count, first_prompt FROM sessions WHERE session_id = ?').get('s1');
  assert.strictEqual(r.tool_calls, 3);
  assert.strictEqual(r.files_edited, 2);
  assert.strictEqual(r.subagent_count, 1);
  assert.strictEqual(r.first_prompt, 'do the thing');

  // A second incremental batch: tool_calls add up; a repeated file does NOT double-count;
  // a new subagent counts; the first prompt is not overwritten.
  applyEnrichment(db, { s1: { toolCalls: 2, files: ['/b.js', '/c.js'], subagentIds: ['agent-2'], firstPrompt: 'LATER prompt' } });
  r = db.prepare('SELECT tool_calls, files_edited, subagent_count, first_prompt FROM sessions WHERE session_id = ?').get('s1');
  assert.strictEqual(r.tool_calls, 5, 'tool_calls additive');
  assert.strictEqual(r.files_edited, 3, 'distinct files a,b,c');
  assert.strictEqual(r.subagent_count, 2);
  assert.strictEqual(r.first_prompt, 'do the thing', 'first prompt kept');
  db.close();
});

// ========== classify re-run when a session grows ==========

test('classifyNewSessions: re-classifies a session that gained a subagent', () => {
  const db = tmpDb();
  insertSession(db, 's1', 'claude', { turns: 10, models_json: '{"claude-sonnet-4":8000}', output: 8000 });
  db.prepare("UPDATE sessions SET first_prompt = 'work on the form handler' WHERE session_id = 's1'").run();

  // First pass (default mode, unclassified) -> moderate T2.
  let res = classifyNewSessions(db, MOCK_CONFIG, {});
  assert.strictEqual(res.classified, 1);
  let a = db.prepare('SELECT adequate_tier FROM advisor_sessions WHERE session_id = ?').get('s1');
  assert.strictEqual(a.adequate_tier, 'T2');

  // Session gains a subagent, then targeted re-classification -> T3.
  applyEnrichment(db, { s1: { subagentIds: ['agent-1'] } });
  res = classifyNewSessions(db, MOCK_CONFIG, { sessionIds: ['s1'] });
  assert.strictEqual(res.classified, 1);
  a = db.prepare('SELECT adequate_tier FROM advisor_sessions WHERE session_id = ?').get('s1');
  assert.strictEqual(a.adequate_tier, 'T3', 'gaining a subagent bumps the tier');
  db.close();
});

test('classifyNewSessions: skips sessions under 2 turns', () => {
  const db = tmpDb();
  insertSession(db, 's1', 'claude', { turns: 1 });
  const res = classifyNewSessions(db, MOCK_CONFIG, {});
  assert.strictEqual(res.classified, 0);
  assert.strictEqual(res.skipped, 1);
  db.close();
});
