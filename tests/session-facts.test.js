import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { extractLineFacts, collectEvents } from '../collector/providers/claude.js';
import { openDb, applySessionFacts } from '../collector/lib/db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, 'fixtures', 'claude-facts-sample.jsonl');

// ---------------------------------------------------------------------------
// extractLineFacts (pure helper)
// ---------------------------------------------------------------------------

test('extractLineFacts: assistant tool_use blocks -> toolCalls + edited files', () => {
  const facts = extractLineFacts({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'working' },
        { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/x/readme.md' } },
        { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/x/a.js' } },
        { type: 'tool_use', id: 't3', name: 'Write', input: { file_path: '/x/b.md' } },
        { type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'ls' } },
      ],
    },
  });
  assert.strictEqual(facts.kind, 'assistant');
  assert.strictEqual(facts.toolCalls, 4, 'every tool_use counts');
  assert.deepStrictEqual(facts.filesEdited, ['/x/a.js', '/x/b.md'], 'only edit tools yield files');
});

test('extractLineFacts: NotebookEdit notebook_path counts as an edited file', () => {
  const facts = extractLineFacts({
    type: 'assistant',
    message: {
      content: [{ type: 'tool_use', id: 't1', name: 'NotebookEdit', input: { notebook_path: '/x/n.ipynb' } }],
    },
  });
  assert.deepStrictEqual(facts.filesEdited, ['/x/n.ipynb']);
});

test('extractLineFacts: assistant line without tool_use returns null', () => {
  assert.strictEqual(
    extractLineFacts({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }),
    null
  );
  assert.strictEqual(extractLineFacts({ type: 'assistant', message: { content: 'plain' } }), null);
});

test('extractLineFacts: opening user prompt (parentUuid null) is captured', () => {
  const facts = extractLineFacts({
    type: 'user',
    parentUuid: null,
    timestamp: '2026-07-10T18:00:00.000Z',
    message: { role: 'user', content: 'Refactor the collector into modules.' },
  });
  assert.strictEqual(facts.kind, 'user');
  assert.strictEqual(facts.promptText, 'Refactor the collector into modules.');
  assert.strictEqual(facts.ts, '2026-07-10T18:00:00.000Z');
});

test('extractLineFacts: non-opening / plumbing user lines return null', () => {
  // mid-conversation (parentUuid set)
  assert.strictEqual(
    extractLineFacts({ type: 'user', parentUuid: 'u1', message: { content: 'more work' } }),
    null
  );
  // tool_result content
  assert.strictEqual(
    extractLineFacts({
      type: 'user',
      parentUuid: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] },
    }),
    null
  );
  // command wrapper and interrupted markers
  assert.strictEqual(
    extractLineFacts({ type: 'user', parentUuid: null, message: { content: '<command-name>/clear</command-name>' } }),
    null
  );
  assert.strictEqual(
    extractLineFacts({ type: 'user', parentUuid: null, message: { content: '[Request interrupted by user]' } }),
    null
  );
  // sidechain / meta
  assert.strictEqual(
    extractLineFacts({ type: 'user', parentUuid: null, isSidechain: true, message: { content: 'hello' } }),
    null
  );
  assert.strictEqual(
    extractLineFacts({ type: 'user', parentUuid: null, isMeta: true, message: { content: 'hello' } }),
    null
  );
});

test('extractLineFacts: long prompts are truncated to 500 chars + ellipsis', () => {
  const facts = extractLineFacts({
    type: 'user',
    parentUuid: null,
    message: { content: 'x'.repeat(900) },
  });
  assert.strictEqual(facts.promptText.length, 501);
  assert.ok(facts.promptText.endsWith('…'));
});

// ---------------------------------------------------------------------------
// collectEvents end-to-end: sessionFacts alongside events
// ---------------------------------------------------------------------------

function memoryCursorStore() {
  const map = new Map();
  return {
    get: (p) => map.get(p) ?? null,
    save: (p, c) => map.set(p, c),
  };
}

test('collectEvents returns sessionFacts for the fixture transcript', async () => {
  const tmp = mkdtempSync(join(os.tmpdir(), 'facts-test-'));
  try {
    const projDir = join(tmp, 'projects', '-Users-anthony-Projects-test-proj');
    mkdirSync(projDir, { recursive: true });
    copyFileSync(FIXTURE, join(projDir, 'facts-session-1.jsonl'));

    const ctx = {
      config: { claudeDir: tmp, homeDir: '/Users/anthony' },
      log: () => {},
    };
    const { events, sessionFacts } = await collectEvents(ctx, memoryCursorStore());

    assert.strictEqual(events.length, 3, 'three assistant usage events');
    assert.strictEqual(sessionFacts.length, 1, 'one session in the fixture');
    const f = sessionFacts[0];
    assert.strictEqual(f.sessionId, 'facts-session-1');
    assert.strictEqual(f.provider, 'claude');
    assert.strictEqual(f.toolCalls, 4, 'Read+Edit and Edit+Write');
    assert.deepStrictEqual(
      f.filesEdited.sort(),
      ['/Users/anthony/Projects/test-proj/docs/b.md', '/Users/anthony/Projects/test-proj/src/a.js'],
      'a.js deduped, README read (not edited) excluded'
    );
    assert.strictEqual(
      f.firstPrompt,
      'Rename the helper function and fix the typo in the README, please.',
      'the opening prompt, not the mid-session follow-up'
    );
    assert.strictEqual(f.firstPromptTs, '2026-07-10T18:00:00.000Z');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// applySessionFacts: fills the sessions columns, idempotent where it must be
// ---------------------------------------------------------------------------

test('applySessionFacts fills tool_calls / files_edited / first_prompt', () => {
  const tmp = mkdtempSync(join(os.tmpdir(), 'facts-db-'));
  const db = openDb(join(tmp, 'test.db'));
  try {
    const facts = [{
      sessionId: 's1',
      provider: 'claude',
      toolCalls: 4,
      filesEdited: ['/x/a.js', '/x/b.md'],
      firstPrompt: 'Fix the typo.',
      firstPromptTs: '2026-07-10T18:00:00.000Z',
    }];
    applySessionFacts(db, facts);

    let row = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get('s1');
    assert.ok(row, 'stub sessions row created');
    assert.strictEqual(row.provider, 'claude');
    assert.strictEqual(Number(row.tool_calls), 4);
    assert.strictEqual(Number(row.files_edited), 2);
    assert.strictEqual(row.first_prompt, 'Fix the typo.');

    // A later batch: 2 more tool calls, one file already known + one new,
    // and (defensively) a different "first" prompt that must NOT overwrite.
    applySessionFacts(db, [{
      sessionId: 's1',
      provider: 'claude',
      toolCalls: 2,
      filesEdited: ['/x/a.js', '/x/c.ts'],
      firstPrompt: 'A wrong later prompt',
      firstPromptTs: null,
    }]);
    row = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get('s1');
    assert.strictEqual(Number(row.tool_calls), 6, 'deltas accumulate');
    assert.strictEqual(Number(row.files_edited), 3, 'distinct files only');
    assert.strictEqual(row.first_prompt, 'Fix the typo.', 'first prompt is never overwritten');
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('applySessionFacts tolerates empty facts and missing fields', () => {
  const tmp = mkdtempSync(join(os.tmpdir(), 'facts-db2-'));
  const db = openDb(join(tmp, 'test.db'));
  try {
    assert.strictEqual(applySessionFacts(db, []), 0);
    assert.strictEqual(applySessionFacts(db, null), 0);
    assert.strictEqual(applySessionFacts(db, [{ sessionId: 's2', provider: 'claude' }]), 1);
    const row = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get('s2');
    assert.strictEqual(Number(row.tool_calls), 0);
    assert.strictEqual(Number(row.files_edited), 0);
    assert.strictEqual(row.first_prompt, null);
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
