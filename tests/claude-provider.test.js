import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAssistantLine, parseTurnMetric, getParseErrors, isFabricatedReset } from '../collector/providers/claude.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('claude.parseAssistantLine over every line in fixture', (t) => {
  const fixturePath = join(__dirname, 'fixtures', 'claude-transcript-sample.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const lines = content.trim().split('\n');

  let validCount = 0;
  let errorCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch (e) {
      errorCount++;
      continue;
    }

    const event = parseAssistantLine(obj, {
      sessionId: obj.sessionId,
      project: obj.cwd ? obj.cwd.split('/').pop() : 'test',
      lineNo: i + 1
    });

    if (event) {
      validCount++;
      // Verify contract
      assert.strictEqual(typeof event.provider, 'string', 'provider is string');
      assert.strictEqual(event.provider, 'claude', 'provider is claude');
      assert.ok(event.model && event.model !== 'unknown', `model non-empty: ${event.model}`);
      assert.strictEqual(typeof event.ts, 'string', 'ts is ISO string');
      assert.strictEqual(typeof event.requestId, 'string', 'requestId is string');
      assert.ok(event.requestId.length > 0, 'requestId non-empty');
      // Tokens must be non-negative ints
      assert.ok(Number.isInteger(event.input) && event.input >= 0, 'input non-negative int');
      assert.ok(Number.isInteger(event.output) && event.output >= 0, 'output non-negative int');
    }
  }

  assert.ok(validCount > 0, `parsed ${validCount} valid assistant events`);
  console.log(`  parsed ${validCount} events, ${errorCount} parse errors`);
});

test('claude.parseAssistantLine with isSubagent flag', (t) => {
  const fixturePath = join(__dirname, 'fixtures', 'claude-subagent-sample.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const lines = content.trim().split('\n');

  let subagentCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    const event = parseAssistantLine(obj, {
      isSubagent: obj.isSidechain ? 1 : 0,
      sessionId: obj.sessionId,
      project: obj.cwd ? obj.cwd.split('/').pop() : 'test',
      lineNo: i + 1
    });

    if (event) {
      if (event.isSubagent === 1) {
        subagentCount++;
      }
      assert.strictEqual(event.isSubagent, obj.isSidechain ? 1 : 0, 'isSubagent flag matches');
      assert.ok(event.model && event.model !== 'unknown', 'model present in subagent line');
    }
  }

  assert.ok(subagentCount > 0, `found ${subagentCount} subagent events`);
  console.log(`  found ${subagentCount} subagent events`);
});

test('claude.parseAssistantLine ignores non-assistant type', (t) => {
  const userLine = {
    type: 'user',
    message: { content: 'hello' },
    timestamp: '2026-07-15T12:00:00Z'
  };

  const event = parseAssistantLine(userLine);
  assert.strictEqual(event, null, 'user lines return null');
});

test('claude.parseAssistantLine handles missing message.usage', (t) => {
  const noUsageLine = {
    type: 'assistant',
    message: { id: 'msg-1', model: 'claude-fable' },
    timestamp: '2026-07-15T12:00:00Z',
    requestId: 'req-1'
  };

  const initialErrors = getParseErrors(); // reset counter
  const event = parseAssistantLine(noUsageLine);
  const newErrors = getParseErrors(); // get count since last call

  assert.strictEqual(event, null, 'returns null when usage missing');
  assert.strictEqual(newErrors, 1, 'increments parse error counter');
});

test('claude.parseAssistantLine uses requestId fallbacks in order', (t) => {
  // Case 1: obj.requestId takes priority
  const line1 = {
    type: 'assistant',
    requestId: 'obj-request-id',
    message: { id: 'msg-id', usage: { input_tokens: 1, output_tokens: 2 } },
    timestamp: '2026-07-15T12:00:00Z',
    sessionId: 'sess-1'
  };
  const event1 = parseAssistantLine(line1);
  assert.strictEqual(event1.requestId, 'obj-request-id', 'obj.requestId preferred');

  // Case 2: message.id fallback
  const line2 = {
    type: 'assistant',
    message: { id: 'msg-id', usage: { input_tokens: 1, output_tokens: 2 } },
    timestamp: '2026-07-15T12:00:00Z',
    sessionId: 'sess-1'
  };
  const event2 = parseAssistantLine(line2);
  assert.strictEqual(event2.requestId, 'msg-id', 'message.id used as fallback');

  // Case 3: synthetic fallback (when lineNo is provided, uses sessionId:lineNo)
  const line3 = {
    type: 'assistant',
    message: { usage: { input_tokens: 1, output_tokens: 2 } },
    timestamp: '2026-07-15T12:00:00Z',
    sessionId: 'sess-1',
    uuid: 'uuid-123'
  };
  const event3 = parseAssistantLine(line3, { sessionId: 'sess-1', lineNo: 42 });
  assert.strictEqual(event3.requestId, 'sess-1:42', 'synthetic fallback is sessionId:lineNo');
});

test('claude.parseAssistantLine normalizes tokens to 0', (t) => {
  const lineWithNulls = {
    type: 'assistant',
    message: {
      id: 'msg-1',
      usage: {
        input_tokens: null,
        output_tokens: undefined,
        cache_creation_input_tokens: 'not-a-number',
        web_search_requests: NaN
      }
    },
    timestamp: '2026-07-15T12:00:00Z',
    requestId: 'req-1'
  };

  const event = parseAssistantLine(lineWithNulls);
  assert.strictEqual(event.input, 0, 'null input becomes 0');
  assert.strictEqual(event.output, 0, 'undefined output becomes 0');
  assert.strictEqual(event.cacheCreation, 0, 'invalid cache becomes 0');
  assert.strictEqual(event.webSearch, 0, 'NaN web_search becomes 0');
});

test('claude.parseTurnMetric keeps effort and native speed mode', () => {
  const line = {
    type: 'assistant',
    model: 'claude-sonnet-5',
    effort: 'medium',
    message: {
      id: 'msg-metrics',
      usage: {
        input_tokens: 20,
        output_tokens: 40,
        speed: 'standard',
        service_tier: 'standard',
      },
    },
    timestamp: '2026-08-03T12:00:00Z',
    sessionId: 'sess-metrics',
  };
  const event = parseAssistantLine(line, { sessionId: 'sess-metrics', project: 'test', lineNo: 1 });
  const metric = parseTurnMetric(line, event);
  assert.ok(metric);
  assert.strictEqual(metric.model, 'claude-sonnet-5');
  assert.strictEqual(metric.effort, 'medium');
  assert.strictEqual(metric.speedMode, 'standard');
  assert.strictEqual(metric.outputTokens, 40);
  assert.strictEqual(metric.durationMs, null);
  assert.strictEqual(metric.timeToFirstTokenMs, null);
});

test('claude.getParseErrors resets counter', (t) => {
  // Trigger some errors
  parseAssistantLine({
    type: 'assistant',
    message: { id: 'msg' }
  });
  parseAssistantLine({
    type: 'assistant',
    message: { usage: { input_tokens: 1, output_tokens: 1 } }
  });

  const count1 = getParseErrors();
  assert.ok(count1 > 0, 'getParseErrors returns error count');

  const count2 = getParseErrors();
  assert.strictEqual(count2, 0, 'counter reset after read');
});

test('claude.isFabricatedReset detects exactly capturedAt+3600s', (t) => {
  const capturedAtIso = '2026-07-15T12:00:00Z';
  const capturedAtMs = new Date(capturedAtIso).getTime();

  // Exactly 3600 seconds later: fabricated
  const resetsAtMs = capturedAtMs + 3_600_000;
  const resetsAtIso = new Date(resetsAtMs).toISOString();
  const fabricated = isFabricatedReset(resetsAtIso, capturedAtIso);
  assert.strictEqual(fabricated, true, 'exactly +3600s is fabricated');

  // 3600 seconds as epoch seconds
  const fabricatedEpoch = isFabricatedReset(Math.floor(resetsAtMs / 1000), capturedAtIso);
  assert.strictEqual(fabricatedEpoch, true, 'epoch seconds works too');
});

test('claude.isFabricatedReset allows epsilon tolerance (±90s)', (t) => {
  const capturedAtIso = '2026-07-15T12:00:00Z';
  const capturedAtMs = new Date(capturedAtIso).getTime();

  // +3600s - 90s = 3510s gap: should still be fabricated (within epsilon)
  const justInside = new Date(capturedAtMs + 3_510_000).toISOString();
  assert.strictEqual(isFabricatedReset(justInside, capturedAtIso), true, '+3510s (within epsilon) is fabricated');

  // +3600s + 90s = 3690s gap: should still be fabricated
  const otherSide = new Date(capturedAtMs + 3_690_000).toISOString();
  assert.strictEqual(isFabricatedReset(otherSide, capturedAtIso), true, '+3690s (within epsilon) is fabricated');

  // +3600s + 91s = outside epsilon: NOT fabricated
  const justOutside = new Date(capturedAtMs + 3_691_000).toISOString();
  assert.strictEqual(isFabricatedReset(justOutside, capturedAtIso), false, '+3691s (outside epsilon) is NOT fabricated');

  // +3600s - 91s = outside epsilon: NOT fabricated
  const tooSmall = new Date(capturedAtMs + 3_509_000).toISOString();
  assert.strictEqual(isFabricatedReset(tooSmall, capturedAtIso), false, '+3509s (outside epsilon) is NOT fabricated');
});

test('claude.isFabricatedReset returns false for real resets (far from 3600s)', (t) => {
  const capturedAtIso = '2026-07-15T12:00:00Z';
  const capturedAtMs = new Date(capturedAtIso).getTime();

  // +7200s (2 hours): real reset
  const realReset = new Date(capturedAtMs + 7_200_000).toISOString();
  assert.strictEqual(isFabricatedReset(realReset, capturedAtIso), false, '+7200s is a real reset');

  // +1800s (30 min): real reset
  const halfHour = new Date(capturedAtMs + 1_800_000).toISOString();
  assert.strictEqual(isFabricatedReset(halfHour, capturedAtIso), false, '+1800s is a real reset');
});

test('claude.isFabricatedReset handles missing/invalid inputs gracefully', (t) => {
  assert.strictEqual(isFabricatedReset(null, '2026-07-15T12:00:00Z'), false, 'null resetsAt -> false');
  assert.strictEqual(isFabricatedReset(undefined, '2026-07-15T12:00:00Z'), false, 'undefined resetsAt -> false');
  assert.strictEqual(isFabricatedReset('garbage', '2026-07-15T12:00:00Z'), false, 'unparseable resetsAt -> false');
  assert.strictEqual(isFabricatedReset(3600000, null), false, 'null capturedAt -> false');
  assert.strictEqual(isFabricatedReset(3600000, 'garbage'), false, 'unparseable capturedAt -> false');
  assert.strictEqual(isFabricatedReset(NaN, '2026-07-15T12:00:00Z'), false, 'NaN resetsAt -> false');
});

test('claude.collectLimits handles Fable limit buckets in OAuth API & statusline fallback', async (t) => {
  const { collectLimits } = await import('../collector/providers/claude.js');
  const fakeSecrets = {
    readKeychain: () => Promise.resolve(JSON.stringify({
      claudeAiOauth: { accessToken: 'fake-token', expiresAt: Date.now() + 100000 }
    }))
  };

  // Mock global fetch to return Fable bucket
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      five_hour: { utilization: 40, resets_at: '2026-08-06T08:00:00Z' },
      seven_day: { utilization: 9, resets_at: '2026-08-12T06:00:00Z' },
      seven_day_fable: { utilization: 0, resets_at: '2026-08-12T06:00:00Z' }
    })
  });

  try {
    const res = await collectLimits({ secrets: fakeSecrets, config: {} });
    assert.strictEqual(res.windows.length, 3, 'contains 5-hour, Weekly, and Weekly Fable windows');
    const fableWin = res.windows.find(w => w.key === 'seven_day_fable');
    assert.ok(fableWin, 'found seven_day_fable window');
    assert.strictEqual(fableWin.label, 'Weekly Fable');
    assert.strictEqual(fableWin.utilization, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('claude.collectLimits maps the current limits array and hides internal buckets', async () => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  resetKeychainResolution();
  const fakeSecrets = {
    readKeychain: () => Promise.resolve(JSON.stringify({
      claudeAiOauth: { accessToken: 'fake-token', expiresAt: Date.now() + 100000 }
    }))
  };
  const sessionReset = '2026-08-21T18:00:00Z';
  const weeklyReset = '2026-08-26T18:00:00Z';
  const fableReset = '2026-08-26T17:30:00Z';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      five_hour: { utilization: 57, resets_at: sessionReset },
      seven_day: { utilization: 68, resets_at: weeklyReset },
      nimbus_quill: { utilization: 0, resets_at: null },
      limits: [
        { kind: 'session', group: 'session', percent: 57, resets_at: sessionReset, is_active: false },
        { kind: 'weekly_all', group: 'weekly', percent: 68, resets_at: weeklyReset, is_active: false },
        {
          kind: 'weekly_scoped',
          group: 'weekly',
          percent: 100,
          resets_at: fableReset,
          scope: { model: { id: null, display_name: 'Fable' }, surface: null },
          is_active: true
        }
      ]
    })
  });

  try {
    const res = await collectLimits({ secrets: fakeSecrets, config: {} });
    assert.deepStrictEqual(
      res.windows.map(({ key, label, utilization, resetsAt }) => ({ key, label, utilization, resetsAt })),
      [
        { key: 'five_hour', label: '5-hour', utilization: 57, resetsAt: sessionReset },
        { key: 'seven_day', label: 'Weekly', utilization: 68, resetsAt: weeklyReset },
        { key: 'seven_day_fable', label: 'Weekly Fable', utilization: 100, resetsAt: fableReset }
      ],
      'official limits array values replace/extend legacy buckets'
    );
    assert.ok(!res.windows.some((window) => /nimbus/i.test(window.key + window.label)), 'Nimbus is not a window');
  } finally {
    globalThis.fetch = originalFetch;
    resetKeychainResolution();
  }
});

test('claude.collectLimits does not invent Fable when the official scoped limit is absent', async () => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  resetKeychainResolution();
  const fakeSecrets = {
    readKeychain: () => Promise.resolve(JSON.stringify({
      claudeAiOauth: { accessToken: 'fake-token', expiresAt: Date.now() + 100000 }
    }))
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      five_hour: { utilization: 57, resets_at: '2026-08-21T18:00:00Z' },
      seven_day: { utilization: 68, resets_at: '2026-08-26T18:00:00Z' },
      nimbus_quill: { utilization: 0, resets_at: null },
      limits: [
        { kind: 'session', group: 'session', percent: 57, is_active: false },
        { kind: 'weekly_all', group: 'weekly', percent: 68, is_active: false }
      ]
    })
  });

  try {
    const res = await collectLimits({ secrets: fakeSecrets, config: {} });
    assert.deepStrictEqual(res.windows.map((window) => window.key), ['five_hour', 'seven_day']);
    assert.ok(!res.windows.some((window) => window.key.includes('fable')), 'no synthetic Fable row');
    assert.ok(!res.windows.some((window) => window.key === 'nimbus_quill'), 'no internal bucket row');
  } finally {
    globalThis.fetch = originalFetch;
    resetKeychainResolution();
  }
});

// ---------------------------------------------------------------------------------------
// data/claude-auth-state.json may sharpen or briefly excuse a live auth failure — never
// bury one. On 2026-08-06 it was stuck at authenticated:true from 11 hours earlier because
// the refresh script kept deferring, and that stale `true` silenced the "sign in again"
// dialog while the dashboard served frozen numbers all morning.
// ---------------------------------------------------------------------------------------

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';

/** A ctx whose Keychain entry parses but carries no token — exactly today's failure. */
function tokenlessCtx(dataDir, authState) {
  const nowSec = Math.floor(Date.now() / 1000);
  writeFileSync(
    join(dataDir, 'claude-ratelimits.json'),
    JSON.stringify({
      capturedAt: new Date().toISOString(),
      rate_limits: {
        five_hour: {
          used_percentage: 12,
          resets_at: nowSec + 3600,
          capturedAt: new Date().toISOString()
        }
      }
    })
  );
  if (authState) {
    writeFileSync(join(dataDir, 'claude-auth-state.json'), JSON.stringify(authState));
  }
  return {
    secrets: { readKeychain: () => Promise.resolve(JSON.stringify({ claudeAiOauth: {} })) },
    config: { claudeStatuslineFile: join(dataDir, 'claude-ratelimits.json') },
    log: () => {}
  };
}

test('claude.collectLimits: a stale "authenticated" file cannot hide a live auth failure', async (t) => {
  const { collectLimits } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  try {
    const elevenHoursAgo = new Date(Date.now() - 11 * 3600 * 1000).toISOString();
    const res = await collectLimits(
      tokenlessCtx(dataDir, { authenticated: true, checkedAt: elevenHoursAgo })
    );

    assert.strictEqual(res.source, 'statusline_file', 'fell back to the local snapshot');
    assert.strictEqual(res.meta.authFailed, true, 'the dead sign-in is reported, not hidden');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude.collectLimits: a fresh "authenticated" file rides out a normal renewal gap', async (t) => {
  const { collectLimits } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  try {
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const res = await collectLimits(
      tokenlessCtx(dataDir, { authenticated: true, checkedAt: twoMinutesAgo })
    );

    assert.strictEqual(res.meta.authFailed, false, 'no nagging while a refresh is in flight');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude.collectLimits: no state file at all still reports the auth failure', async (t) => {
  const { collectLimits } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  try {
    const res = await collectLimits(tokenlessCtx(dataDir, null));
    assert.strictEqual(res.meta.authFailed, true);
    assert.match(res.meta.authError, /no Claude Code OAuth access token/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude.collectLimits: an explicit failure state supplies the actionable reason', async (t) => {
  const { collectLimits } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  try {
    const res = await collectLimits(
      tokenlessCtx(dataDir, {
        authenticated: false,
        reason: 'Claude sign-in expired — open Terminal, run claude, then type /login',
        updatedAt: new Date().toISOString()
      })
    );

    assert.strictEqual(res.meta.authFailed, true);
    assert.match(res.meta.authError, /run claude, then type \/login/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------
// Which Keychain entry holds the login is no longer a constant: Claude Code 2.1.223 left
// the plain "Claude Code-credentials" entry tokenless and keeps per-profile
// "Claude Code-credentials-<hash>" entries beside it.
// ---------------------------------------------------------------------------------------

const OAUTH_BODY = {
  five_hour: { utilization: 40, resets_at: '2026-08-06T08:00:00Z' },
  seven_day: { utilization: 9, resets_at: '2026-08-12T06:00:00Z' }
};

/**
 * Runs collectLimits against a fake Keychain. Returns { result, opened, listed }.
 *
 * `entries` is an ARRAY of { service, account?, payload }, not a map keyed by service —
 * because the real Keychain lets several items share one service name, and a map made
 * that case impossible to express. A lookup with no account returns the FIRST matching
 * entry, which is exactly how `security find-generic-password -s` behaves.
 */
async function withFakeKeychain(entries, run) {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  resetKeychainResolution();
  const opened = [];
  const listed = [];
  const ctx = {
    secrets: {
      readKeychain: (service, account) => {
        opened.push(account === undefined ? service : `${service}#${account}`);
        const match = entries.find(
          (e) =>
            e.service === service &&
            (account === undefined || (e.account ?? null) === account)
        );
        if (!match) return Promise.reject(new Error('not found'));
        return Promise.resolve(JSON.stringify(match.payload));
      },
      listKeychainEntries: (prefix) => {
        listed.push(prefix);
        return Promise.resolve(
          entries
            .filter((e) => e.service.startsWith(prefix))
            .map((e) => ({ service: e.service, account: e.account ?? null }))
        );
      }
    },
    // Point the fallback at a path that does not exist, so these tests exercise the OAuth
    // path alone and never read the real data/claude-ratelimits.json on this Mac.
    config: { claudeStatuslineFile: join(os.tmpdir(), 'no-such-statusline-snapshot.json') },
    log: () => {}
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => OAUTH_BODY });
  try {
    return { result: await run(collectLimits, ctx), opened, listed };
  } finally {
    globalThis.fetch = originalFetch;
    resetKeychainResolution();
  }
}

const liveEntry = { claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 3600_000 } };

test('claude.collectLimits falls back to a sibling Keychain entry when the plain one is empty', async (t) => {
  const { result, opened } = await withFakeKeychain(
    [
      { service: 'Claude Code-credentials', payload: { claudeAiOauth: {} } },
      { service: 'Claude Code-credentials-1a9ef385', payload: liveEntry }
    ],
    (collectLimits, ctx) => collectLimits(ctx)
  );

  assert.strictEqual(result.source, 'oauth_api', 'the official numbers come back');
  assert.ok(
    opened.some((s) => s.startsWith('Claude Code-credentials-1a9ef385')),
    'the sibling entry was tried'
  );
});

// ---------------------------------------------------------------------------------------
// The 2026-08-05 regression, in one test.
//
// An MCP OAuth flow wrote a second item under the SAME service name as the real login,
// account "unknown", holding only mcpOAuth. `find-generic-password -s` returns one match
// and returned that one, so the app declared the login gone — for two days, while it sat
// in the Keychain, valid. It even produced a (wrong) bug report against Claude Code.
// A lookup that ignores the account cannot tell these two items apart.
// ---------------------------------------------------------------------------------------
test('claude: an MCP-only entry sharing the service name cannot hide the real login', async (t) => {
  const me = os.userInfo().username;
  const { result, opened } = await withFakeKeychain(
    [
      // First — so the bare, account-less lookup lands on it, as it did on the real Mac.
      { service: 'Claude Code-credentials', account: 'unknown', payload: { mcpOAuth: { a: 1 } } },
      { service: 'Claude Code-credentials', account: me, payload: liveEntry }
    ],
    (collectLimits, ctx) => collectLimits(ctx)
  );

  assert.strictEqual(result.source, 'oauth_api', 'the live login is found despite the shadow');
  assert.ok(
    opened.includes(`Claude Code-credentials#${me}`),
    'the entry was reopened by account, not just by service name'
  );
});

test('claude: an entry that stops resolving triggers a fresh sweep, not a stuck provider', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  resetKeychainResolution();

  // Round 1 resolves the sibling. Round 2: that entry is gone and the login has moved.
  let round = 1;
  const opened = [];
  const ctx = {
    secrets: {
      readKeychain: (service, account) => {
        opened.push(`${round}:${service}#${account ?? ''}`);
        if (round === 1 && service === 'Claude Code-credentials-aaaa') {
          return Promise.resolve(JSON.stringify(liveEntry));
        }
        if (round === 2 && service === 'Claude Code-credentials-bbbb') {
          return Promise.resolve(JSON.stringify(liveEntry));
        }
        return Promise.resolve(JSON.stringify({ mcpOAuth: {} }));
      },
      listKeychainEntries: () =>
        Promise.resolve(
          round === 1
            ? [{ service: 'Claude Code-credentials-aaaa', account: 'unknown' }]
            : [{ service: 'Claude Code-credentials-bbbb', account: 'unknown' }]
        )
    },
    config: { claudeStatuslineFile: join(os.tmpdir(), 'no-such-statusline-snapshot.json') },
    log: () => {}
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => OAUTH_BODY });
  try {
    assert.strictEqual((await collectLimits(ctx)).source, 'oauth_api', 'round 1 resolves');
    round = 2;
    assert.strictEqual(
      (await collectLimits(ctx)).source,
      'oauth_api',
      'round 2 re-sweeps and finds the login at its new home'
    );
    assert.ok(
      opened.some((s) => s.startsWith('2:Claude Code-credentials-bbbb')),
      'the new entry was actually opened in round 2'
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetKeychainResolution();
  }
});

test('rankKeychainCandidates puts the exact service and the user account first', async (t) => {
  const { rankKeychainCandidates } = await import('../collector/providers/claude.js');
  const ranked = rankKeychainCandidates(
    [
      { service: 'Claude Code-credentials-aaaa', account: 'unknown' },
      { service: 'Claude Code-credentials', account: 'unknown' },
      { service: 'Claude Code-credentials-bbbb', account: 'anthony' },
      { service: 'Claude Code-credentials', account: 'anthony' }
    ],
    'Claude Code-credentials',
    'anthony'
  );
  assert.deepStrictEqual(
    ranked.map((e) => `${e.service}#${e.account}`),
    [
      'Claude Code-credentials#anthony',
      'Claude Code-credentials#unknown',
      'Claude Code-credentials-bbbb#anthony',
      'Claude Code-credentials-aaaa#unknown'
    ]
  );
});

test('claude.collectLimits prefers the configured entry and never sweeps when it works', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  resetKeychainResolution();
  let listCalls = 0;
  const ctx = {
    secrets: {
      readKeychain: () => Promise.resolve(JSON.stringify(liveEntry)),
      listKeychainEntries: () => { listCalls++; return Promise.resolve([]); }
    },
    config: { providers: { claude: { keychainService: 'Custom-credentials' } } },
    log: () => {}
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => OAUTH_BODY });
  try {
    const res = await collectLimits(ctx);
    assert.strictEqual(res.source, 'oauth_api');
    assert.strictEqual(listCalls, 0, 'no Keychain sweep while the configured entry works');
  } finally {
    globalThis.fetch = originalFetch;
    resetKeychainResolution();
  }
});

test('claude.collectLimits caps the sweep, then reports the auth failure', async (t) => {
  const entries = [{ service: 'Claude Code-credentials', payload: { claudeAiOauth: {} } }];
  for (let i = 0; i < 20; i++) {
    entries.push({
      service: `Claude Code-credentials-0000000${i}`,
      account: 'unknown',
      payload: { claudeAiOauth: {} }
    });
  }

  const { opened } = await withFakeKeychain(entries, async (collectLimits, ctx) => {
    await assert.rejects(() => collectLimits(ctx), /no Claude Code OAuth access token/);
  });

  // Reading a secret can require Keychain approval, so a 56-entry Mac must not become a
  // wall of prompts. The ranking is what makes a cap this small safe.
  // opened[0] is the initial bare lookup; everything after it is the capped sweep.
  assert.strictEqual(opened.slice(1).length, 6, 'the sweep is capped');
  assert.ok(opened.length < 21, 'nowhere near one prompt per entry');
});

// ---------------------------------------------------------------------------------------
// "No token" has two meanings and only one of them is Anthony's problem. A stored login
// that expired needs /login. No stored login at all means Claude Code keeps its
// credentials out of this app's reach (2.1.223's native install) — he is signed in fine,
// and an alert telling him otherwise is a false alarm.
// ---------------------------------------------------------------------------------------

/** Builds a ctx whose statusline snapshot exists, with a chosen Keychain payload. */
function ctxWithKeychain(dataDir, keychainPayload, authState) {
  const base = tokenlessCtx(dataDir, authState);
  base.secrets.readKeychain = () => Promise.resolve(JSON.stringify(keychainPayload));
  base.secrets.listKeychainEntries = () => Promise.resolve([]);
  return base;
}

test('claude: a Keychain holding only MCP tokens is "unreadable", not an expired sign-in', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  resetKeychainResolution();
  try {
    const res = await collectLimits(ctxWithKeychain(dataDir, { mcpOAuth: { some: 'server' } }, null));

    assert.strictEqual(res.meta.credentialsUnreadable, true, 'recognised as out of reach');
    assert.strictEqual(res.meta.authFailed, false, 'no false "sign in again" alarm');
    assert.strictEqual(res.windows[0].utilization, 12, 'the snapshot is still served');
  } finally {
    resetKeychainResolution();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude: an expired stored login is still reported as a real auth failure', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  resetKeychainResolution();
  try {
    const res = await collectLimits(
      ctxWithKeychain(dataDir, { claudeAiOauth: { refreshToken: 'r' } }, null)
    );

    assert.notStrictEqual(res.meta.credentialsUnreadable, true);
    assert.strictEqual(res.meta.authFailed, true, 'a login that exists and is broken does alert');
  } finally {
    resetKeychainResolution();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude: an out-of-reach login is not overridden by a stale failure state file', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  resetKeychainResolution();
  try {
    const res = await collectLimits(
      ctxWithKeychain(dataDir, { mcpOAuth: {} }, {
        authenticated: false,
        reason: 'Claude sign-in expired — open Terminal, run claude, then type /login',
        updatedAt: new Date(Date.now() - 86400_000).toISOString()
      })
    );

    assert.strictEqual(res.meta.authFailed, false, 'yesterday’s verdict does not revive the alarm');
  } finally {
    resetKeychainResolution();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude: an out-of-reach login keeps its own message, not a stale "sign-in expired"', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  resetKeychainResolution();
  try {
    const res = await collectLimits(
      ctxWithKeychain(dataDir, { mcpOAuth: {} }, {
        authenticated: false,
        reason: 'Claude sign-in expired — open Terminal, run claude, then type /login',
        updatedAt: new Date().toISOString()
      })
    );

    assert.strictEqual(res.meta.authFailed, false);
    assert.doesNotMatch(
      res.meta.authError || '',
      /sign-in expired/,
      'a wrong verdict from an earlier run is not repeated to the user'
    );
  } finally {
    resetKeychainResolution();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------
// A login entry can exist and still carry no accessToken for a moment: Claude Code caught
// mid refresh. The sweep used to run once per process (module flag `keychainSweepDone`),
// so landing on that moment turned into a permanent "sign-in expired, run claude then
// /login" verdict until the collector was restarted by hand. Restarting it at
// 2026-09-07T18:20Z immediately found the login fine. See
// docs/runs/2026-09-07-pool-reset-rule/decisions/2026-09-07T18-26Z-l4-login-self-heal.md.
// ---------------------------------------------------------------------------------------

test('claude: a login entry present but mid refresh throws a distinguishable error, not a false "expired" verdict', async (t) => {
  const me = os.userInfo().username;
  const midRefreshEntry = {
    service: 'Claude Code-credentials',
    account: me,
    payload: { claudeAiOauth: {} } // present, but no accessToken yet
  };

  await withFakeKeychain([midRefreshEntry], async (collectLimits, ctx) => {
    const logs = [];
    ctx.log = (level, msg) => logs.push({ level, msg });

    await assert.rejects(
      () => collectLimits(ctx),
      (err) => {
        assert.strictEqual(
          err.loginPresentButMidRefresh,
          true,
          'the thrown error carries the distinguishing detail'
        );
        assert.match(err.message, /mid refresh/);
        return true;
      }
    );

    assert.ok(
      logs.some((l) => /login entry present but mid refresh/.test(l.msg)),
      `expected the plain "mid refresh" log line, got: ${JSON.stringify(logs)}`
    );
    assert.ok(
      !logs.some((l) => /no Keychain entry holds a usable login/.test(l.msg)),
      'the old "open Terminal, run claude, then /login" wording must not fire for this case'
    );
  });
});

test('claude: a mid-refresh login keeps the local snapshot without a false "sign-in expired" alarm', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  resetKeychainResolution();
  const me = os.userInfo().username;
  try {
    const ctx = tokenlessCtx(dataDir, null);
    ctx.secrets.listKeychainEntries = () =>
      Promise.resolve([{ service: 'Claude Code-credentials', account: me }]);

    const res = await collectLimits(ctx);

    assert.strictEqual(res.source, 'statusline_file', 'the local snapshot is still served');
    assert.strictEqual(res.meta.loginPresentButMidRefresh, true, 'flagged as mid refresh');
    assert.strictEqual(res.meta.authFailed, false, 'no false "sign in again" alarm');
    assert.notStrictEqual(res.meta.credentialsUnreadable, true);
  } finally {
    resetKeychainResolution();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------
// The mid-refresh excuse above must not become a permanent muzzle. data/claude-auth-state.json
// (written every 4 hours by scripts/refresh-claude-auth.sh) is an independent signal that can
// catch a login that is really dead, e.g. a spent refresh token whose replacement was never
// written (the 2026-08-04 outage shape), even while the live Keychain read alone would still
// guess "mid refresh". And even with no state file at all, a Keychain entry that keeps
// carrying no accessToken for over an hour has stopped looking like an ordinary refresh.
// ---------------------------------------------------------------------------------------

test('claude: an authoritative state-file failure overrides a live mid-refresh guess', async (t) => {
  const { collectLimits, resetKeychainResolution } = await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  resetKeychainResolution();
  const me = os.userInfo().username;
  try {
    const ctx = tokenlessCtx(dataDir, {
      authenticated: false,
      reason: 'refresh token spent; no replacement was ever written',
      updatedAt: new Date().toISOString()
    });
    ctx.secrets.readKeychain = (service, account) =>
      account === me
        ? Promise.resolve(JSON.stringify({ claudeAiOauth: {} })) // present, no accessToken
        : Promise.reject(new Error('not found'));
    ctx.secrets.listKeychainEntries = () =>
      Promise.resolve([{ service: 'Claude Code-credentials', account: me }]);

    const res = await collectLimits(ctx);

    assert.strictEqual(res.meta.authFailed, true, 'the state file wins over the live mid-refresh guess');
    assert.match(
      res.meta.authError,
      /refresh token spent/,
      'the state file supplies the reason, not the generic mid-refresh message'
    );
    assert.notStrictEqual(
      res.meta.loginPresentButMidRefresh,
      true,
      'no longer excused as mid refresh once the authoritative signal overrides it'
    );
  } finally {
    resetKeychainResolution();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude: a mid-refresh login that outlasts the 60-minute bound flips back to a real alert', async (t) => {
  const { collectLimits, resetKeychainResolution, setKeychainSweepClockForTest } =
    await import('../collector/providers/claude.js');
  const dataDir = mkdtempSync(join(os.tmpdir(), 'claude-auth-test-'));
  resetKeychainResolution();
  const me = os.userInfo().username;
  const START_MS = 1_700_000_000_000; // arbitrary fixed instant

  let clockMs = START_MS;
  setKeychainSweepClockForTest(() => clockMs);

  let loginIsUsable = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => OAUTH_BODY });

  try {
    const ctx = tokenlessCtx(dataDir, null);
    ctx.secrets.readKeychain = (service, account) => {
      if (account !== me) return Promise.reject(new Error('not found'));
      return Promise.resolve(
        JSON.stringify(loginIsUsable ? liveEntry : { claudeAiOauth: {} }) // present, no accessToken until loginIsUsable flips
      );
    };
    ctx.secrets.listKeychainEntries = () =>
      Promise.resolve([{ service: 'Claude Code-credentials', account: me }]);

    // First poll: mid refresh, well within bounds, still excused, exactly as before.
    let res = await collectLimits(ctx);
    assert.strictEqual(res.meta.loginPresentButMidRefresh, true, 'flagged as mid refresh at first');
    assert.strictEqual(res.meta.authFailed, false, 'no alarm yet');

    // A fresh sweep (past the 15-minute retry window) that still finds the very same
    // stuck entry, now more than 60 minutes after the streak started, must stop excusing
    // it: Claude Code did not finish refreshing it, so this is a real failure again.
    clockMs = START_MS + 61 * 60 * 1000;
    res = await collectLimits(ctx);

    assert.strictEqual(res.meta.authFailed, true, 'the bound expired, so the real alert fires');
    assert.notStrictEqual(
      res.meta.loginPresentButMidRefresh,
      true,
      'no longer reported as mid refresh once the bound has passed'
    );
    assert.match(res.meta.authError, /over 60 minutes/);

    // The dead login must not get a fresh 60-minute grace on the next sweep that still
    // finds it stuck, and a poll landing inside the 15-minute retry window between
    // sweeps (which skips sweeping entirely) must carry the same verdict forward rather
    // than quietly reverting to the generic "no usable login" wording. Minutes 62 and
    // 187 land inside a retry window (no new sweep); 77 and 107 land past one (a fresh
    // sweep still finds the same dead entry). Every one of them must stay a real alert.
    for (const minute of [62, 77, 107, 187]) {
      clockMs = START_MS + minute * 60 * 1000;
      res = await collectLimits(ctx);
      assert.strictEqual(res.meta.authFailed, true, `authFailed still true at minute ${minute}`);
      assert.notStrictEqual(
        res.meta.loginPresentButMidRefresh,
        true,
        `loginPresentButMidRefresh still false at minute ${minute}`
      );
      assert.match(
        res.meta.authError,
        /over 60 minutes/,
        `still the timed-out message at minute ${minute}`
      );
    }

    // A usable login appearing afterwards clears the stuck streak: the next sweep past
    // the retry window finds it and reports success, not a lingering alert.
    loginIsUsable = true;
    clockMs = START_MS + 210 * 60 * 1000;
    res = await collectLimits(ctx);
    assert.strictEqual(res.source, 'oauth_api', 'a usable login clears the timed-out streak');
  } finally {
    globalThis.fetch = originalFetch;
    setKeychainSweepClockForTest(null);
    resetKeychainResolution();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('claude: the Keychain sweep retries on a timer instead of once per process', async (t) => {
  const { collectLimits, resetKeychainResolution, setKeychainSweepClockForTest } =
    await import('../collector/providers/claude.js');
  const me = os.userInfo().username;
  resetKeychainResolution();

  let clockMs = 1_700_000_000_000; // arbitrary fixed instant
  setKeychainSweepClockForTest(() => clockMs);

  // round 1: the user's own entry exists but has no accessToken yet (mid refresh).
  // round 2: the same entry has since finished refreshing.
  // A decoy "unknown" account under the same service, permanently tokenless, sits ahead
  // of it in listing order so the bare (account-less) lookup can never shortcut past the
  // sweep, exactly the shadowing shape described in resolveOauth()'s own docstring.
  let round = 1;
  let listCalls = 0;
  const ctx = {
    secrets: {
      readKeychain: (service, account) => {
        if (account === me) {
          return Promise.resolve(
            JSON.stringify(round === 1 ? { claudeAiOauth: {} } : liveEntry)
          );
        }
        return Promise.resolve(JSON.stringify({ mcpOAuth: {} }));
      },
      listKeychainEntries: () => {
        listCalls++;
        return Promise.resolve([
          { service: 'Claude Code-credentials', account: 'unknown' },
          { service: 'Claude Code-credentials', account: me }
        ]);
      }
    },
    config: { claudeStatuslineFile: join(os.tmpdir(), 'no-such-statusline-snapshot.json') },
    log: () => {}
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => OAUTH_BODY });
  try {
    // First call: nothing remembered yet, so it sweeps and finds the mid-refresh entry.
    await assert.rejects(() => collectLimits(ctx), /mid refresh/);
    assert.strictEqual(listCalls, 1, 'the first call sweeps once');

    // A second call well inside the 15-minute retry window must not sweep again, and
    // must still report mid refresh rather than reverting to a bare "no login" verdict.
    clockMs += 5 * 60 * 1000;
    await assert.rejects(() => collectLimits(ctx), /mid refresh/);
    assert.strictEqual(listCalls, 1, 'a call inside the retry window does not re-sweep');

    // Past the 15-minute window, with the entry now resolved: the next call must look
    // again and this time find the login.
    round = 2;
    clockMs += 11 * 60 * 1000; // total elapsed since the first sweep: 16 minutes
    const res = await collectLimits(ctx);
    assert.strictEqual(res.source, 'oauth_api', 'the re-sweep finds the now-refreshed login');
    assert.strictEqual(listCalls, 2, 'a call past the retry window sweeps again');
  } finally {
    globalThis.fetch = originalFetch;
    setKeychainSweepClockForTest(null);
    resetKeychainResolution();
  }
});
