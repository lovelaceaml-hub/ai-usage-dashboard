import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb, setMeta } from '../collector/lib/db.js';
import { startServer } from '../collector/lib/http-server.js';

const baseConfig = {
  port: 0, // ephemeral
  providers: { claude: { enabled: true }, codex: { enabled: true }, gemini: { enabled: false } },
  modelWeights: {
    claude: { opus: 5.0, sonnet: 1.0, haiku: 0.25, default: 1.0 },
    codex: { default: 1.0, mini: 0.25 },
  },
  modelLadders: {
    claude: { T1: 'haiku', T2: 'sonnet', T3: 'opus' },
    codex: { T1: 'mini', T2: 'standard', T3: 'sol' },
  },
  providerPeakWindows: {},
};

function tsAgo(hoursAgo) {
  return new Date(Date.now() - hoursAgo * 3600000).toISOString();
}

async function withServer(seed) {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'advisor-api-test-'));
  const db = openDb(join(tmpDir, 'test.db'));
  setMeta(db, 'hourly_backfill_v1', 'seeded-by-test');
  seed(db);
  const server = await startServer({ config: baseConfig, db, getStatus: () => ({}) });
  const { port } = server.address();
  const get = async (path) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: res.status, body: await res.json() };
  };
  const cleanup = () =>
    new Promise((resolve) => {
      server.close(() => {
        try { db.close(); } catch { /* ignore */ }
        rmSync(tmpDir, { recursive: true, force: true });
        resolve(undefined);
      });
    });
  return { get, cleanup };
}

/** Seed one session, optionally with an advisor verdict. */
function seedSession(db, { id, provider = 'claude', project = 'proj', startedAt, turns = 6,
  output = 4000, toolCalls = 3, filesEdited = 1, subagents = 0, firstPrompt = null,
  verdict = null }) {
  db.prepare(
    `INSERT INTO sessions (session_id, provider, project, started_at, ended_at, turns,
        models_json, output, tool_calls, files_edited, subagent_count, first_prompt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, provider, project, startedAt, startedAt, turns,
    JSON.stringify({ 'claude-opus-4-8': output }), output, toolCalls, filesEdited, subagents, firstPrompt);
  if (verdict) {
    db.prepare(
      `INSERT INTO advisor_sessions
         (session_id, actual_model, adequate_tier, recommended_model, confidence,
          weighted_used, weighted_if_adequate, reasons_json, classified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, verdict.actualModel || 'claude-opus-4-8', verdict.tier, verdict.recommended || 'haiku',
      verdict.confidence || 'medium', verdict.used, verdict.ifAdequate,
      JSON.stringify(verdict.reasons || ['seeded reason for the api test']), startedAt);
  }
}

test('/api/sessions: shape, join with verdicts, newest first', async () => {
  const { get, cleanup } = await withServer((db) => {
    seedSession(db, {
      id: 'api-s1', startedAt: tsAgo(30), firstPrompt: 'Fix the typo.',
      verdict: { tier: 'T1', used: 10000, ifAdequate: 500 },
    });
    seedSession(db, { id: 'api-s2', startedAt: tsAgo(2), turns: 1 }); // unclassified
  });
  try {
    const { status, body } = await get('/api/sessions');
    assert.strictEqual(status, 200);
    assert.strictEqual(body.days, 30, 'default days');
    assert.strictEqual(body.limit, 50, 'default limit');
    assert.strictEqual(body.sessions.length, 2);

    const [newest, older] = body.sessions;
    assert.strictEqual(newest.sessionId, 'api-s2', 'newest first');
    assert.strictEqual(newest.advisor, null, 'unclassified -> advisor null');

    assert.strictEqual(older.sessionId, 'api-s1');
    assert.strictEqual(older.project, 'proj');
    assert.strictEqual(older.turns, 6);
    assert.strictEqual(older.toolCalls, 3);
    assert.strictEqual(older.filesEdited, 1);
    assert.strictEqual(older.firstPrompt, 'Fix the typo.');
    assert.deepStrictEqual(older.models, { 'claude-opus-4-8': 4000 });
    assert.strictEqual(older.advisor.adequateTier, 'T1');
    assert.strictEqual(older.advisor.recommendedModel, 'haiku');
    assert.strictEqual(older.advisor.savings, 9500, 'used - ifAdequate');
    assert.ok(Array.isArray(older.advisor.reasons) && older.advisor.reasons.length);
  } finally {
    await cleanup();
  }
});

test('/api/sessions: provider filter, limit clamp, days window', async () => {
  const { get, cleanup } = await withServer((db) => {
    seedSession(db, { id: 'api-c1', provider: 'claude', startedAt: tsAgo(1) });
    seedSession(db, { id: 'api-x1', provider: 'codex', startedAt: tsAgo(2) });
    seedSession(db, { id: 'api-old', provider: 'claude', startedAt: tsAgo(24 * 40) }); // 40 days ago
  });
  try {
    const claudeOnly = await get('/api/sessions?provider=claude');
    assert.deepStrictEqual(
      claudeOnly.body.sessions.map((s) => s.sessionId),
      ['api-c1'],
      'provider filter + 30-day default window excludes the old session'
    );

    const wide = await get('/api/sessions?days=60');
    assert.strictEqual(wide.body.sessions.length, 3, 'wider window includes the old session');

    const limited = await get('/api/sessions?days=60&limit=1');
    assert.strictEqual(limited.body.sessions.length, 1);

    const clamped = await get('/api/sessions?limit=9999');
    assert.strictEqual(clamped.body.limit, 500, 'limit clamps to 500');
  } finally {
    await cleanup();
  }
});

test('/api/advisor: summary, top sessions by savings, no weekly report yet', async () => {
  const { get, cleanup } = await withServer((db) => {
    seedSession(db, {
      id: 'adv-big', startedAt: tsAgo(10),
      verdict: { tier: 'T1', used: 20000, ifAdequate: 1000 },
    });
    seedSession(db, {
      id: 'adv-small', startedAt: tsAgo(11),
      verdict: { tier: 'T2', recommended: 'sonnet', used: 5000, ifAdequate: 1000 },
    });
    seedSession(db, {
      id: 'adv-ok', startedAt: tsAgo(12),
      verdict: { tier: 'T3', recommended: 'claude-opus-4-8', used: 9000, ifAdequate: 9000 },
    });
  });
  try {
    const { status, body } = await get('/api/advisor');
    assert.strictEqual(status, 200);
    assert.strictEqual(body.days, 7, 'default trailing week');
    assert.strictEqual(body.weekly, null, 'no stored weekly report');
    assert.strictEqual(body.summary.classifiedCount, 3);
    assert.strictEqual(body.summary.overProvisionedCount, 2);
    assert.strictEqual(body.summary.totalSavings, 19000 + 4000);
    assert.ok('claude' in body.summary.calibration, 'calibration keyed per provider');
    assert.strictEqual(body.summary.calibration.claude, null, 'no rollups/snapshots -> null');

    assert.deepStrictEqual(
      body.topSessions.map((s) => s.sessionId),
      ['adv-big', 'adv-small'],
      'sorted by savings, justified session excluded'
    );
    assert.strictEqual(body.topSessions[0].advisor.savings, 19000);
  } finally {
    await cleanup();
  }
});

test('/api/advisor: includes the stored weekly report when one exists', async () => {
  const { get, cleanup } = await withServer((db) => {
    db.prepare('INSERT INTO advisor_weekly (week_start, report_json) VALUES (?, ?)').run(
      '2026-07-05',
      JSON.stringify({ weekStart: '2026-07-05', headline: 'Seeded headline.' })
    );
  });
  try {
    const { body } = await get('/api/advisor?days=14');
    assert.strictEqual(body.days, 14);
    assert.strictEqual(body.weekly.headline, 'Seeded headline.');
  } finally {
    await cleanup();
  }
});
