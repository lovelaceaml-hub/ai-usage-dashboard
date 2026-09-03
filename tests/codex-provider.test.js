import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowFromRateLimit, createRolloutParser, pickNewestSnapshot, _resetLimitSnapshotCache } from '../collector/providers/codex.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('codex.windowFromRateLimit labels by window_minutes', (t) => {
  // 5-hour window: 240-360 minutes
  const fiveHour = windowFromRateLimit('primary', {
    used_percent: 45.2,
    window_minutes: 300,
    resets_at: 1753612800  // epoch seconds
  });
  assert.strictEqual(fiveHour.label, '5-hour', '300 minutes -> 5-hour');
  assert.strictEqual(fiveHour.utilization, 45.2, 'uses used_percent');
  assert.ok(fiveHour.resetsAt.includes('T'), 'resetsAt is ISO string');

  // Weekly window: 10000-10200 minutes
  const weekly = windowFromRateLimit('secondary', {
    used_percent: 78.5,
    window_minutes: 10080,
    resets_at: 1754044800
  });
  assert.strictEqual(weekly.label, 'Weekly', '10080 minutes -> Weekly');

  // Unknown minutes: generic label
  const custom = windowFromRateLimit('custom', {
    used_percent: 50,
    window_minutes: 720,  // 12 hours
    resets_at: 1753699200
  });
  assert.strictEqual(custom.label, '12-hour window', 'unknown minutes get generic label');
});

test('codex.windowFromRateLimit handles epoch seconds to ISO', (t) => {
  const rl = {
    used_percent: 50,
    window_minutes: 300,
    resets_at: 1753612800  // 2025-01-27 12:00:00 UTC
  };

  const win = windowFromRateLimit('test', rl);
  const d = new Date(win.resetsAt);
  assert.ok(d.getFullYear() > 2024, 'converts epoch seconds to valid ISO');
});

test('codex.windowFromRateLimit handles null secondary', (t) => {
  const win = windowFromRateLimit('secondary', null);
  assert.strictEqual(win, null, 'null rate_limit returns null');

  // Empty object has no used_percent, but creates window with utilization=0
  const win2 = windowFromRateLimit('secondary', {});
  assert.ok(win2, 'empty object still creates window (with util 0)');
  assert.strictEqual(win2.utilization, 0, 'missing used_percent defaults to 0');
});

test('codex.createRolloutParser emits correct deltas', (t) => {
  const parser = createRolloutParser('rollout-sample.jsonl');

  // Feed session_meta
  const sessionMeta = {
    type: 'session_meta',
    payload: {
      id: 'sess-123',
      cwd: '/Users/me/Projects'
    }
  };
  assert.strictEqual(parser.feed(sessionMeta, 1), null, 'session_meta returns null');

  // Feed turn_context (sets model)
  const turnContext = {
    type: 'turn_context',
    payload: { model: 'gpt-4-turbo' }
  };
  assert.strictEqual(parser.feed(turnContext, 2), null, 'turn_context returns null');

  // Feed first token_count: 100 input, 50 output
  const tokenCount1 = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:00Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 100,
          cached_input_tokens: 0,
          output_tokens: 50,
          reasoning_output_tokens: 0
        }
      }
    }
  };
  const ev1 = parser.feed(tokenCount1, 3);
  assert.ok(ev1, 'first token_count produces event');
  assert.strictEqual(ev1.input, 100, 'input delta is 100');
  assert.strictEqual(ev1.output, 50, 'output delta is 50');
  assert.strictEqual(ev1.reasoningOutput, 0, 'reasoning delta is 0');
  assert.strictEqual(ev1.model, 'gpt-4-turbo', 'uses model from turn_context');

  // Feed second token_count: 150 input (delta=50), 100 output (delta=50)
  const tokenCount2 = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:01Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 150,
          cached_input_tokens: 0,
          output_tokens: 100,
          reasoning_output_tokens: 0
        }
      }
    }
  };
  const ev2 = parser.feed(tokenCount2, 4);
  assert.ok(ev2, 'second token_count produces event');
  assert.strictEqual(ev2.input, 50, 'input delta is 150-100=50');
  assert.strictEqual(ev2.output, 50, 'output delta is 100-50=50');
});

test('codex.createRolloutParser clamps negative deltas to 0', (t) => {
  const parser = createRolloutParser('rollout-sample.jsonl');

  // Feed high initial count
  const high = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:00Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 1000,
          cached_input_tokens: 0,
          output_tokens: 1000,
          reasoning_output_tokens: 0
        }
      }
    }
  };
  parser.feed(high, 1);

  // Feed slightly lower count on just input (partial rollback)
  const partial = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:01Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 950,  // delta = -50, clamped to 0
          cached_input_tokens: 0,
          output_tokens: 1050,  // delta = 50
          reasoning_output_tokens: 0
        }
      }
    }
  };
  const ev = parser.feed(partial, 2);
  assert.ok(ev, 'partial rollback produces event (output increased)');
  assert.strictEqual(ev.input, 0, 'negative input delta clamped to 0');
  assert.strictEqual(ev.output, 50, 'positive output delta preserved');
});

test('codex.createRolloutParser skips zero-delta events', (t) => {
  const parser = createRolloutParser('rollout.jsonl');

  // First count
  const first = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:00Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 100,
          cached_input_tokens: 0,
          output_tokens: 50,
          reasoning_output_tokens: 0
        }
      }
    }
  };
  parser.feed(first, 1);

  // Same count (zero delta)
  const same = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:01Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 100,
          cached_input_tokens: 0,
          output_tokens: 50,
          reasoning_output_tokens: 0
        }
      }
    }
  };
  const ev = parser.feed(same, 2);
  assert.strictEqual(ev, null, 'zero-delta event returns null');
});

test('codex.createRolloutParser tracks subagent_activity', (t) => {
  const parser = createRolloutParser('rollout.jsonl');

  // Turn context
  const turn = { type: 'turn_context', payload: { model: 'gpt-4' } };
  parser.feed(turn, 1);

  // Sub-agent activity marker
  const subagent = { type: 'sub_agent_activity', payload: { type: 'sub_agent_activity' } };
  parser.feed(subagent, 2);

  // Token count while sub-agent is active
  const tc = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:00Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 100,
          cached_input_tokens: 0,
          output_tokens: 50,
          reasoning_output_tokens: 0
        }
      }
    }
  };
  const ev = parser.feed(tc, 3);
  assert.strictEqual(ev.isSubagent, 1, 'event marked with isSubagent=1');

  // New turn context resets subagent flag
  const turn2 = { type: 'turn_context', payload: { model: 'gpt-4' } };
  parser.feed(turn2, 4);

  // Next token count should not be marked as subagent
  const tc2 = {
    type: 'token_count',
    timestamp: '2026-07-15T12:00:01Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 150,
          cached_input_tokens: 0,
          output_tokens: 100,
          reasoning_output_tokens: 0
        }
      }
    }
  };
  const ev2 = parser.feed(tc2, 5);
  assert.strictEqual(ev2.isSubagent, 0, 'subagent flag reset on turn_context');
});

test('codex.createRolloutParser emits effort and timing metrics on task completion', () => {
  const parser = createRolloutParser('rollout-metrics.jsonl');
  parser.feed({
    type: 'turn_context',
    timestamp: '2026-08-03T12:00:00Z',
    payload: {
      model: 'gpt-5.6-sol',
      turn_id: 'turn-1',
      effort: 'high',
      collaboration_mode: { settings: { reasoning_effort: 'high' } },
    },
  }, 1);
  parser.feed({
    type: 'token_count',
    timestamp: '2026-08-03T12:00:03Z',
    payload: {
      type: 'token_count',
      info: { total_token_usage: {
        input_tokens: 100,
        cached_input_tokens: 0,
        output_tokens: 80,
        reasoning_output_tokens: 10,
      } },
    },
  }, 2);
  parser.feed({
    type: 'event_msg',
    timestamp: '2026-08-03T12:00:10Z',
    payload: {
      type: 'task_complete',
      turn_id: 'turn-1',
      completed_at: 1785758410,
      duration_ms: 10000,
      time_to_first_token_ms: 2000,
    },
  }, 3);

  const metrics = parser.drainTurnMetrics();
  assert.strictEqual(metrics.length, 1);
  assert.strictEqual(metrics[0].model, 'gpt-5.6-sol');
  assert.strictEqual(metrics[0].effort, 'high');
  assert.strictEqual(metrics[0].turnId, 'turn-1');
  assert.strictEqual(metrics[0].durationMs, 10000);
  assert.strictEqual(metrics[0].timeToFirstTokenMs, 2000);
  assert.strictEqual(metrics[0].outputTokens, 80);
  assert.strictEqual(metrics[0].outputTokensPerSec, 10);
});

test('codex.createRolloutParser stream with fixture file', (t) => {
  const fixturePath = join(__dirname, 'fixtures', 'codex-rollout-sample.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const lines = content.trim().split('\n');

  const parser = createRolloutParser('codex-rollout-sample.jsonl');

  let eventCount = 0;
  let totalInputDelta = 0;
  let totalOutputDelta = 0;
  let totalReasoningDelta = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    const ev = parser.feed(obj, i + 1);
    if (ev) {
      eventCount++;
      totalInputDelta += ev.input;
      totalOutputDelta += ev.output;
      totalReasoningDelta += ev.reasoningOutput;

      // Verify contract
      assert.strictEqual(ev.provider, 'codex', 'provider is codex');
      assert.ok(ev.model && ev.model !== 'unknown', 'model non-empty');
      assert.ok(Number.isInteger(ev.input) && ev.input >= 0, 'input non-negative int');
      assert.ok(Number.isInteger(ev.output) && ev.output >= 0, 'output non-negative int');
      assert.ok(Number.isInteger(ev.reasoningOutput) && ev.reasoningOutput >= 0, 'reasoning non-negative int');
    }
  }

  assert.ok(eventCount > 0, `processed ${eventCount} events from fixture`);
  console.log(`  processed ${eventCount} events: input ${totalInputDelta}, output ${totalOutputDelta}, reasoning ${totalReasoningDelta}`);
});

test('codex.windowFromRateLimit Monthly label for 43200 window_minutes', (t) => {
  const monthly = windowFromRateLimit('monthly', {
    used_percent: 75.5,
    window_minutes: 43200,  // 43200 is in [43000, 44700] range
    resets_at: 1753958400
  });
  assert.strictEqual(monthly.label, 'Monthly', '43200 minutes -> Monthly');
  assert.strictEqual(monthly.utilization, 75.5, 'uses used_percent');

  // Edge case: lower bound
  const lowerBound = windowFromRateLimit('monthly', {
    used_percent: 50,
    window_minutes: 43000,
    resets_at: 1753958400
  });
  assert.strictEqual(lowerBound.label, 'Monthly', '43000 minutes (lower bound) -> Monthly');

  // Edge case: upper bound
  const upperBound = windowFromRateLimit('monthly', {
    used_percent: 50,
    window_minutes: 44700,
    resets_at: 1753958400
  });
  assert.strictEqual(upperBound.label, 'Monthly', '44700 minutes (upper bound) -> Monthly');

  // Just outside upper bound
  const tooLarge = windowFromRateLimit('monthly', {
    used_percent: 50,
    window_minutes: 44701,
    resets_at: 1753958400
  });
  assert.strictEqual(tooLarge.label, '745-hour window', '44701 is outside range');
});

test('codex.pickNewestSnapshot prefers newer embedded timestamp over newer mtime', (t) => {
  const now = Date.now();
  // Scenario: idle session (newer mtime, old ts) vs active session (older mtime, newer ts)
  const candidates = [
    {
      snapshot: { ts: '2026-07-15T10:00:00Z', rateLimits: { primary: { used_percent: 56, window_minutes: 300 } } },
      mtimeMs: now // newest mtime, but older timestamp
    },
    {
      snapshot: { ts: '2026-07-15T14:00:00Z', rateLimits: { primary: { used_percent: 89, window_minutes: 300 } } },
      mtimeMs: now - 3600000 // older mtime, but newer timestamp
    }
  ];

  const picked = pickNewestSnapshot(candidates);
  assert.ok(picked, 'picked a snapshot');
  assert.strictEqual(picked.snapshot.rateLimits.primary.used_percent, 89, 'chose the one with newer ts (89%), not newer mtime');
});

test('codex.pickNewestSnapshot falls back to mtime when ts is missing', (t) => {
  const baseTime = Date.now();
  // Create realistic timestamps that are clearly different
  const oldTs = new Date(baseTime - 7200000).toISOString(); // 2 hours ago
  const candidates = [
    {
      snapshot: { rateLimits: { primary: { used_percent: 50, window_minutes: 300 } } }, // no ts, newer mtime
      mtimeMs: baseTime - 1000
    },
    {
      snapshot: { ts: oldTs, rateLimits: { primary: { used_percent: 60, window_minutes: 300 } } }, // has ts but older mtime
      mtimeMs: baseTime - 7200000
    }
  ];

  const picked = pickNewestSnapshot(candidates);
  assert.ok(picked, 'picked a snapshot');
  // When comparing: first has effectiveTime = mtimeMs (now-1000), second has effectiveTime = oldTs (now-7200000)
  // The first one's mtime is newer, so it should win
  assert.strictEqual(picked.snapshot.rateLimits.primary.used_percent, 50, 'mtime wins when first has no ts');
});

test('codex.pickNewestSnapshot returns null for empty array', (t) => {
  const picked = pickNewestSnapshot([]);
  assert.strictEqual(picked, null, 'empty array returns null');
});

test('codex.pickNewestSnapshot returns null when all candidates lack snapshots', (t) => {
  const candidates = [
    { snapshot: null, mtimeMs: 1000 },
    { snapshot: undefined, mtimeMs: 2000 }
  ];
  const picked = pickNewestSnapshot(candidates);
  assert.strictEqual(picked, null, 'no valid snapshots returns null');
});

test('codex.pickNewestSnapshot unparseable ts falls back to mtime', (t) => {
  const now = Date.now();
  const candidates = [
    {
      snapshot: { ts: 'not-a-valid-date', rateLimits: { primary: { used_percent: 50, window_minutes: 300 } } },
      mtimeMs: now
    },
    {
      snapshot: { ts: 'garbage', rateLimits: { primary: { used_percent: 60, window_minutes: 300 } } },
      mtimeMs: now - 1000
    }
  ];

  const picked = pickNewestSnapshot(candidates);
  assert.ok(picked, 'picked a snapshot');
  // Both have unparseable ts, so mtime wins. The first has newer mtime.
  assert.strictEqual(picked.snapshot.rateLimits.primary.used_percent, 50, 'chose by mtime when both ts unparse');
});

test('codex.windowFromRateLimit labels Spark from its reported window length', (t) => {
  const sparkWin = windowFromRateLimit('spark', {
    used_percent: 0,
    window_minutes: 300,
    resets_at: 1786514400
  });
  assert.ok(sparkWin, 'spark window created');
  assert.strictEqual(sparkWin.label, '5-hour GPT-5.3 Codex Spark');
  assert.strictEqual(sparkWin.utilization, 0);

  const weeklySparkWin = windowFromRateLimit('spark', {
    used_percent: 12,
    window_minutes: 10080,
    resets_at: 1786514400
  });
  assert.strictEqual(weeklySparkWin.label, 'Weekly GPT-5.3 Codex Spark');

  const unknownLengthSparkWin = windowFromRateLimit('spark', {
    used_percent: 15,
    resets_at: 1786514400
  });
  assert.strictEqual(
    unknownLengthSparkWin.label,
    'GPT-5.3 Codex Spark limit',
    'does not invent a weekly cadence when the provider omits it'
  );
});

test('codex.collectLimits does not synthesize Spark when rateLimits has no Spark key', async (t) => {
  const { collectLimits } = await import('../collector/providers/codex.js');
  const tempDir = mkdtempSync(join(os.tmpdir(), 'codex-no-spark-'));
  const sessionsDir = join(tempDir, 'sessions', '2026', '08', '07');
  const fixturePath = join(tempDir, 'sessions', '2026', '08', '07', `rollout-${Date.now()}.jsonl`);
  try {
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(
      fixturePath,
      [
        JSON.stringify({
          type: 'turn_context',
          timestamp: '2026-08-07T12:00:00Z',
          payload: { model: 'gpt-5.6-sol' },
        }),
        JSON.stringify({
          type: 'event_msg',
          timestamp: '2026-08-07T12:00:05Z',
          payload: {
            type: 'token_count',
            rate_limits: {
              primary: {
                used_percent: 2,
                window_minutes: 10080,
                resets_at: 1733606400,
              },
            },
          },
        }),
      ].join('\n') + '\n',
      { encoding: 'utf8' }
    );
    const res = await collectLimits({
      config: {
        codexDir: tempDir,
        providers: { codex: { scanHorizonHours: 100000 } },
      },
    });
    assert.strictEqual(
      res.windows.some((w) => w.key === 'spark'),
      false,
      'spark window must only appear when Spark data is provided'
    );
    const primaryWin = res.windows.find((w) => w.key === 'primary');
    assert.ok(primaryWin, 'primary window is still collected');
    assert.strictEqual(primaryWin.label, 'Weekly', 'primary window keeps its semantic label');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('codex.collectLimits preserves explicit Spark window data', async (t) => {
  const { collectLimits } = await import('../collector/providers/codex.js');
  const tempDir = mkdtempSync(join(os.tmpdir(), 'codex-spark-explicit-'));
  const sessionsDir = join(tempDir, 'sessions', '2026', '08', '07');
  const fixturePath = join(tempDir, 'sessions', '2026', '08', '07', `rollout-${Date.now()}.jsonl`);
  try {
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(
      fixturePath,
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-08-07T12:00:05Z',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: {
              used_percent: 82,
              window_minutes: 10080,
              resets_at: 1733606400,
            },
            spark: {
              used_percent: 15,
              resets_at: 1733606400,
            },
          },
        },
      }) + '\n',
      { encoding: 'utf8' }
    );
    const res = await collectLimits({
      config: {
        codexDir: tempDir,
        providers: { codex: { scanHorizonHours: 100000 } },
      },
    });
    assert.strictEqual(res.windows.some((w) => w.key === 'spark'), true, 'explicit spark key is preserved');
    const sparkWin = res.windows.find((w) => w.key === 'spark');
    assert.ok(sparkWin, 'spark window exists');
    assert.strictEqual(sparkWin.utilization, 15, 'explicit spark utilization preserved');
    assert.strictEqual(
      sparkWin.label,
      'GPT-5.3 Codex Spark limit',
      'explicit Spark data without a duration does not invent a weekly cadence'
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('codex.collectLimits keeps the weekly Spark window instead of reporting only the empty 5-hour one', async (t) => {
  const { collectLimits } = await import('../collector/providers/codex.js');
  const tempDir = mkdtempSync(join(os.tmpdir(), 'codex-spark-weekly-'));
  const sessionsDir = join(tempDir, 'sessions', '2026', '09', '03');
  const fixturePath = join(sessionsDir, `rollout-${Date.now()}.jsonl`);
  try {
    mkdirSync(sessionsDir, { recursive: true });
    // Verbatim shape of a real refused Spark turn recorded 2026-09-03: the 5-hour
    // window is genuinely empty while the weekly window is exhausted.
    writeFileSync(
      fixturePath,
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-09-03T16:28:14Z',
        payload: {
          type: 'token_count',
          rate_limits: {
            limit_id: 'codex_bengalfox',
            limit_name: 'GPT-5.3-Codex-Spark',
            primary: { used_percent: 0.0, window_minutes: 300, resets_at: 1788496096 },
            secondary: { used_percent: 100.0, window_minutes: 10080, resets_at: 1788907332 },
          },
        },
      }) + '\n',
      { encoding: 'utf8' }
    );
    const res = await collectLimits({
      config: {
        codexDir: tempDir,
        providers: { codex: { scanHorizonHours: 100000 } },
      },
    });

    const sparkFiveHour = res.windows.find((w) => w.key === 'spark');
    assert.ok(sparkFiveHour, 'the 5-hour Spark window is still reported');
    assert.strictEqual(sparkFiveHour.utilization, 0, '5-hour Spark window is genuinely empty');

    const sparkWeekly = res.windows.find((w) => w.key === 'spark_weekly');
    assert.ok(sparkWeekly, 'the weekly Spark window must not be dropped');
    assert.strictEqual(sparkWeekly.utilization, 100, 'weekly Spark window is exhausted');
    assert.strictEqual(sparkWeekly.label, 'Weekly GPT-5.3 Codex Spark');
    assert.strictEqual(
      sparkWeekly.resetsAt,
      new Date(1788907332 * 1000).toISOString(),
      'weekly Spark reset is the real one, not the 5-hour reset'
    );

    assert.strictEqual(
      res.windows.some((w) => w.key === 'primary' || w.key === 'secondary'),
      false,
      'a Spark snapshot must not be reported as main-pool Codex usage'
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('codex.collectLimits surfaces the weekly Spark window and the provider limit flag from wham/usage', async (t) => {
  const { collectLimits } = await import('../collector/providers/codex.js');
  const tempDir = mkdtempSync(join(os.tmpdir(), 'codex-wham-spark-'));
  const sessionsDir = join(tempDir, 'sessions', '2026', '09', '03');
  const originalFetch = globalThis.fetch;
  try {
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(
      join(tempDir, 'auth.json'),
      JSON.stringify({ tokens: { access_token: 'test-token', account_id: 'test-account' } }),
      { encoding: 'utf8' }
    );
    // A snapshot must exist or collectLimits throws before it ever reaches the network.
    writeFileSync(
      join(sessionsDir, `rollout-${Date.now()}.jsonl`),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-09-03T16:28:14Z',
        payload: {
          type: 'token_count',
          rate_limits: { primary: { used_percent: 5, window_minutes: 300, resets_at: 1788496096 } },
        },
      }) + '\n',
      { encoding: 'utf8' }
    );

    // Verbatim shape returned by the live API on 2026-09-03 while Spark was refusing calls.
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        plan_type: 'prolite',
        rate_limit: {
          primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_at: 1788907331 },
        },
        additional_rate_limits: [
          {
            limit_name: 'GPT-5.3-Codex-Spark',
            metered_feature: 'codex_bengalfox',
            rate_limit: {
              allowed: false,
              limit_reached: true,
              primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_at: 1788497237 },
              secondary_window: { used_percent: 100, limit_window_seconds: 604800, reset_at: 1788907331 },
            },
          },
        ],
      }),
    });

    const res = await collectLimits({
      config: { codexDir: tempDir, providers: { codex: { scanHorizonHours: 100000 } } },
    });
    assert.strictEqual(res.source, 'wham_api', 'the network path is what production uses');

    const sparkFiveHour = res.windows.find((w) => w.key === 'spark');
    assert.ok(sparkFiveHour, '5-hour Spark window still reported');
    assert.strictEqual(sparkFiveHour.utilization, 0);
    assert.strictEqual(sparkFiveHour.limitReached, true, 'an empty window still reports the refusal');

    const sparkWeekly = res.windows.find((w) => w.key === 'spark_weekly');
    assert.ok(sparkWeekly, 'the weekly Spark window must not be dropped');
    assert.strictEqual(sparkWeekly.utilization, 100);
    assert.strictEqual(sparkWeekly.label, 'Weekly GPT-5.3 Codex Spark');
    assert.strictEqual(sparkWeekly.resetsAt, new Date(1788907331 * 1000).toISOString());
    assert.strictEqual(sparkWeekly.limitReached, true);
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(tempDir, { recursive: true, force: true });
  }
});
