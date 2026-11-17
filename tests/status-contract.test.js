// @ts-check
/**
 * Contract-shape test for data/status.json — see docs/STATUS-CONTRACT.md.
 *
 * This is deliberately NOT a behavior test (status-writer.test.js already
 * covers menubar text formatting, staleness, attention thresholds, etc.). Its
 * only job is to assert that every field the Swift menu bar
 * (menubar/Sources/AIUsageMenuBar/StatusModel.swift) decodes, plus the fields
 * the dashboard JS reads, exist on buildStatus()'s output with the right
 * type. A collector-side rename or removal of any of these fields should
 * fail this test and `npm test`, per the additive-only rule in
 * docs/STATUS-CONTRACT.md.
 */
import test from 'node:test';
import assert from 'node:assert';
import { buildStatus } from '../collector/lib/status-writer.js';

const FUTURE_RESET = new Date(Date.now() + 3 * 3600000).toISOString();

function assertType(value, type, path) {
  if (type === 'array') {
    assert.ok(Array.isArray(value), `${path} should be an array, got ${typeof value}`);
    return;
  }
  assert.strictEqual(typeof value, type, `${path} should be ${type}, got ${typeof value}`);
}

function assertNullableType(value, type, path) {
  if (value === null || value === undefined) return;
  assertType(value, type, path);
}

test('status-contract: full shape with every optional field populated', () => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      source: 'statusline_file',
      windows: [
        {
          key: 'five_hour',
          label: '5-hour',
          utilization: 63.5,
          resetsAt: FUTURE_RESET,
          windowMinutes: 300,
        },
      ],
      meta: {
        plan: 'max',
        model: 'claude-fable-5',
        contextWindow: 200000,
        extraUsage: { note: 'passthrough' },
        credits: null,
      },
    },
    antigravity: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      source: 'antigravity_api',
      windows: [
        {
          key: 'gemini_bucket',
          label: 'Gemini pool',
          utilization: 40,
          resetsAt: FUTURE_RESET,
          models: ['gemini-3-pro', 'gemini-3-flash'],
        },
      ],
      meta: {
        plan: 'pro',
        credits: { prompt: { available: 100, monthly: 500 }, flow: { available: 10, monthly: 50 } },
      },
    },
  };

  const config = {
    port: 8990,
    alertThresholds: [80, 95],
    providers: {
      claude: { enabled: true },
      antigravity: { enabled: true },
    },
    menubar: {
      providerLabels: { claude: 'C', antigravity: 'A' },
    },
  };

  const status = buildStatus({ config, providerStates });

  // ---- top level ----
  assertType(status.schemaVersion, 'number', 'schemaVersion');
  assertType(status.generatedAt, 'string', 'generatedAt');
  assert.ok(!Number.isNaN(new Date(status.generatedAt).getTime()), 'generatedAt is valid ISO');
  assertType(status.dashboardUrl, 'string', 'dashboardUrl');
  assertType(status.providers, 'object', 'providers');
  assertType(status.alerts, 'array', 'alerts');
  assertType(status.menubar, 'object', 'menubar');

  // ---- menubar block ----
  assertType(status.menubar.text, 'string', 'menubar.text');
  assertType(status.menubar.tooltip, 'string', 'menubar.tooltip');
  assertType(status.menubar.attention, 'boolean', 'menubar.attention');
  // Compact countdown segment format: "C 63% ↻2h15m" (label, pct, ↻, countdown).
  assert.match(status.menubar.text, /[A-Z] \d+%( ↻\S+)?/, 'menubar.text segment format');

  // ---- per-provider fields (Swift Provider struct + dashboard reads) ----
  for (const name of ['claude', 'antigravity']) {
    const p = status.providers[name];
    assert.ok(p, `providers.${name} exists`);
    assertType(p.ok, 'boolean', `${name}.ok`);
    assertType(p.stale, 'boolean', `${name}.stale`);
    assertNullableType(p.lastSuccessAt, 'string', `${name}.lastSuccessAt`);
    assertNullableType(p.plan, 'string', `${name}.plan`);
    assertNullableType(p.model, 'string', `${name}.model`);
    assertNullableType(p.contextWindow, 'number', `${name}.contextWindow`);
    assertNullableType(p.error, 'string', `${name}.error`);
    assertType(p.parseErrors, 'number', `${name}.parseErrors`);
    assertNullableType(p.source, 'string', `${name}.source`);
    assertNullableType(p.hint, 'string', `${name}.hint`);
    assertNullableType(p.latestTurn, 'object', `${name}.latestTurn`);
    if (p.latestTurn) {
      assertNullableType(p.latestTurn.model, 'string', `${name}.latestTurn.model`);
      assertNullableType(p.latestTurn.effort, 'string', `${name}.latestTurn.effort`);
      assertNullableType(p.latestTurn.speedMode, 'string', `${name}.latestTurn.speedMode`);
      assertNullableType(p.latestTurn.outputTokensPerSec, 'number', `${name}.latestTurn.outputTokensPerSec`);
      assertNullableType(p.latestTurn.timeToFirstTokenMs, 'number', `${name}.latestTurn.timeToFirstTokenMs`);
      assertNullableType(p.latestTurn.durationMs, 'number', `${name}.latestTurn.durationMs`);
      assertType(p.latestTurn.outputTokens, 'number', `${name}.latestTurn.outputTokens`);
      assertNullableType(p.latestTurn.completedAt, 'string', `${name}.latestTurn.completedAt`);
    }
    assertType(p.windows, 'array', `${name}.windows`);
    assertNullableType(p.extraUsage, 'object', `${name}.extraUsage`);
    assertNullableType(p.credits, 'object', `${name}.credits`);
    assertType(p.today, 'object', `${name}.today`);
    assertType(p.today.input, 'number', `${name}.today.input`);
    assertType(p.today.output, 'number', `${name}.today.output`);
    assertType(p.today.cacheRead, 'number', `${name}.today.cacheRead`);
    assertType(p.today.cacheCreation, 'number', `${name}.today.cacheCreation`);
    assertType(p.today.byModel, 'object', `${name}.today.byModel`);
    // buildStatus is called here without a db (see below), so this must be [].
    assertType(p.weeklyModels, 'array', `${name}.weeklyModels`);
    assert.deepStrictEqual(p.weeklyModels, [], `${name}.weeklyModels should be [] when db is absent`);

    // ---- per-window fields (Swift Window struct + dashboard reads) ----
    for (const w of p.windows) {
      assertType(w.key, 'string', `${name}.windows[].key`);
      assertType(w.label, 'string', `${name}.windows[].label`);
      assertType(w.utilization, 'number', `${name}.windows[].utilization`);
      assertNullableType(w.resetsAt, 'string', `${name}.windows[].resetsAt`);
      assertType(w.expired, 'boolean', `${name}.windows[].expired`);
      assertNullableType(w.resetsFriendly, 'string', `${name}.windows[].resetsFriendly`);
      assertNullableType(w.resetsCountdown, 'string', `${name}.windows[].resetsCountdown`);
      if (w.windowMinutes !== undefined) assertType(w.windowMinutes, 'number', `${name}.windows[].windowMinutes`);
      if (w.models !== undefined) assertType(w.models, 'array', `${name}.windows[].models`);
      if (w.suspect !== undefined) assertType(w.suspect, 'boolean', `${name}.windows[].suspect`);
    }
  }

  // ---- Antigravity-specific: models array on the pooled window, and credits shape ----
  const gWindow = status.providers.antigravity.windows.find((w) => w.key === 'gemini_bucket');
  assert.ok(gWindow, 'antigravity gemini_bucket window present');
  assert.ok(Array.isArray(gWindow.models) && gWindow.models.length === 2, 'gemini_bucket carries models[]');

  const credits = status.providers.antigravity.credits;
  assert.ok(credits.prompt && typeof credits.prompt.available === 'number' && typeof credits.prompt.monthly === 'number', 'credits.prompt shape');
  assert.ok(credits.flow && typeof credits.flow.available === 'number' && typeof credits.flow.monthly === 'number', 'credits.flow shape');

  // resetsFriendly/resetsCountdown should actually be populated (not just typed
  // correctly) when resetsAt is a valid future timestamp — this is the pair of
  // fields StatusModel.swift added support for; regression here would mean the
  // Swift app silently falls back to its own (slightly different) formatter.
  const claudeWindow = status.providers.claude.windows[0];
  assert.ok(claudeWindow.resetsFriendly, 'resetsFriendly populated for a live future window');
  assert.ok(claudeWindow.resetsCountdown, 'resetsCountdown populated for a live future window');
});

test('status-contract: suspect field is omitted (not false) when not applicable', () => {
  const providerStates = {
    codex: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      source: 'codex_api',
      windows: [
        { key: 'primary', label: '5-hour', utilization: 10, resetsAt: FUTURE_RESET },
      ],
      meta: {},
    },
  };
  const config = {
    port: 8990,
    alertThresholds: [80, 95],
    providers: { codex: { enabled: true } },
    menubar: { providerLabels: { codex: 'X' } },
  };

  const status = buildStatus({ config, providerStates });
  const w = status.providers.codex.windows[0];
  assert.strictEqual(w.suspect, undefined, 'suspect is only present when true, per the LimitWindow contract');
});

test('status-contract: Copilot credits and catalog are additive, older providers need neither', () => {
  const credits={used:50,allowance:7000,remaining:6950,period:'2026-11',resetsAt:FUTURE_RESET};
  const status=buildStatus({config:{providers:{copilot:{enabled:true}}},providerStates:{copilot:{ok:true,stale:false,windows:[],meta:{creditUsage:credits,availableModels:['Gemini 4 Hydrogen']}}}});
  assert.deepStrictEqual(status.providers.copilot.creditUsage,credits);
  assert.deepStrictEqual(status.providers.copilot.availableModels,['Gemini 4 Hydrogen']);
  assert.strictEqual(status.schemaVersion,1);
  assert.ok(Array.isArray(status.providers.copilot.windows));
});

test('Antigravity headline uses its most restrictive Gemini pool, never another family', () => {
  const config={providers:{antigravity:{enabled:true}}};
  const p={ok:true,stale:false,meta:{},windows:[{key:'gemini_bucket',utilization:10},{key:'gemini_bucket_2',utilization:89},{key:'claude_gpt_bucket',utilization:99}]};
  assert.match(buildStatus({config,providerStates:{antigravity:p}}).menubar.text,/89%/);
  p.windows=[{key:'claude_gpt_bucket',utilization:0}];
  assert.doesNotMatch(buildStatus({config,providerStates:{antigravity:p}}).menubar.text,/0%/);
});
