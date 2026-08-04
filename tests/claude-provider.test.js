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
