// Shared fixture for the Results API tests: a synthetic ledger, a synthetic
// manifest and a seeded temporary database. Every name here is made up.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { openDb, setMeta } from '../../../collector/lib/db.js';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(here, '.');
export const LEDGER_FIXTURE = join(FIXTURE_DIR, 'ledger-synthetic.csv');
export const ledgerText = () => readFileSync(LEDGER_FIXTURE, 'utf8');

/** The fixture's clock: every expected number assumes this instant. */
export const NOW_MS = Date.parse('2026-10-01T12:00:00Z'); // September is complete

/** The ledger thread id of the Codex helper run (row b1). */
export const CODEX_HELPER_THREAD = '01a0aaaa-0000-7000-8000-000000000001';

export const MODEL_WEIGHTS = {
  comment: 'test weights, same shape as config.json',
  claude: { fable: 5.0, opus: 5.0, sonnet: 1.0, haiku: 0.25, default: 1.0 },
  codex: { default: 1.0, mini: 0.25 },
  gemini: { flash: 0.5, pro: 1.0, default: 1.0 },
};

/**
 * Inserts one usage event.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function insertEvent(db, { id, provider, session, model, ts, input = 0, output = 0, cacheCreation = 0, isSubagent = 0 }) {
  db.prepare(
    `INSERT INTO usage_events (request_id, provider, session_id, project, model, ts, input, output, cache_creation, is_subagent)
     VALUES (?, ?, ?, 'p', ?, ?, ?, ?, ?, ?)`
  ).run(id, provider, session, model, ts, input, output, cacheCreation, isSubagent);
}

/**
 * Seeds the database used by the fixture's expected numbers.
 *
 * Codex: month total 100000 weighted; one chat session (20000 weighted, in the
 * current weekly window) and one helper session whose id is a ledger thread
 * id. Weekly window: primary 50 percent used, resets two days after NOW, so
 * the budget is 20000 / 0.5 = 40000.
 *
 * Claude: month total `claudeMonth`; parent-1 has 25000 main-thread usage, a
 * logged helper subagent (ledger r1, 9000) and an unlogged subagent (200).
 * parent-2 has 500 main-thread usage and one logged helper subagent (r2):
 * the database says 20000 while the ledger's inflated figure is 35200.
 * seven_day is 5 percent used, under the 10 percent floor.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{claudeMonth?: number, codexMonth?: number}} [opts]
 */
export function seedDb(db, opts = {}) {
  const claudeMonth = opts.claudeMonth ?? 1000000;
  const codexMonth = opts.codexMonth ?? 100000;
  const rollup = db.prepare(
    `INSERT INTO daily_rollups (day, provider, model, project, weighted) VALUES (?, ?, 'm', 'p', ?)`
  );
  rollup.run('2026-09-15', 'codex', codexMonth);
  rollup.run('2026-09-15', 'claude', claudeMonth);

  const snap = db.prepare(
    `INSERT INTO limit_snapshots (provider, window_key, utilization, resets_at, captured_at) VALUES (?, ?, ?, ?, ?)`
  );
  snap.run('codex', 'primary', 50, new Date(NOW_MS + 2 * 86400000).toISOString(), '2026-10-01T11:00:00Z');
  snap.run('claude', 'seven_day', 5, new Date(NOW_MS + 3 * 86400000).toISOString(), '2026-10-01T11:00:00Z');

  // Codex helper run (excluded from chats) and one everyday chat.
  insertEvent(db, { id: 'c-h1', provider: 'codex', session: CODEX_HELPER_THREAD, model: 'gpt-6-luna', ts: '2026-09-10T10:05:00Z', input: 600, output: 100 });
  insertEvent(db, { id: 'c-1', provider: 'codex', session: 'codex-chat-1', model: 'gpt-6-luna', ts: '2026-09-28T10:00:00Z', input: 10000, output: 2500 });

  // Claude parent-1: main 25000, logged helper subagent 9000, unlogged subagent 200.
  insertEvent(db, { id: 'k-1', provider: 'claude', session: 'claude-parent-1', model: 'claude-opus-5-5', ts: '2026-09-20T10:00:00Z', input: 1000, output: 1000 });
  insertEvent(db, { id: 'k-2', provider: 'claude', session: 'claude-parent-1', model: 'claude-opus-5-5', ts: '2026-09-20T10:05:00Z', input: 1000, output: 200, isSubagent: 1 });
  insertEvent(db, { id: 'k-3', provider: 'claude', session: 'claude-parent-1', model: 'claude-haiku-4-5', ts: '2026-09-20T10:06:00Z', input: 400, output: 100, isSubagent: 1 });
  // Claude parent-2: main 500, one logged helper subagent 20000.
  insertEvent(db, { id: 'k-4', provider: 'claude', session: 'claude-parent-2', model: 'claude-sonnet-5', ts: '2026-09-20T11:00:00Z', input: 100, output: 100 });
  insertEvent(db, { id: 'k-5', provider: 'claude', session: 'claude-parent-2', model: 'claude-opus-5-5', ts: '2026-09-20T11:05:00Z', input: 2000, output: 500, isSubagent: 1 });

  const sub = db.prepare(`INSERT INTO session_subagents (session_id, agent_id) VALUES (?, ?)`);
  sub.run('claude-parent-1', 'agent-a1111111111111111.jsonl');
  sub.run('claude-parent-1', 'agent-afffffffffffffff0.jsonl');
  sub.run('claude-parent-2', 'agent-a2222222222222222.jsonl');

  const sess = db.prepare(
    `INSERT INTO sessions (session_id, provider, project, started_at, ended_at) VALUES (?, ?, 'p', ?, ?)`
  );
  sess.run('claude-parent-1', 'claude', '2026-09-20T10:00:00Z', '2026-09-20T10:30:00Z');
  sess.run('claude-parent-2', 'claude', '2026-09-20T11:00:00Z', '2026-09-20T11:10:00Z');
  sess.run('codex-chat-1', 'codex', '2026-09-28T10:00:00Z', '2026-09-28T10:12:00Z');
  sess.run(CODEX_HELPER_THREAD, 'codex', '2026-09-10T10:00:00Z', '2026-09-10T10:10:00Z');
}

/**
 * A temporary directory with a seeded database.
 * @param {{claudeMonth?: number, codexMonth?: number, seed?: boolean}} [opts]
 */
export function makeTempDb(opts) {
  const dir = mkdtempSync(join(os.tmpdir(), 'results-api-test-'));
  const db = openDb(join(dir, 'usage.db'));
  setMeta(db, 'hourly_backfill_v1', 'seeded-by-test');
  if (!opts || opts.seed !== false) seedDb(db, opts);
  const cleanup = () => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, db, cleanup };
}
