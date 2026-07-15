import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowFromRateLimit, createRolloutParser } from '../collector/providers/codex.js';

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
