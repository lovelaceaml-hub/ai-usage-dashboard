import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { buildStatus, isExpiredWindow } from '../collector/lib/status-writer.js';
import { openDb } from '../collector/lib/db.js';

const testConfig = {
  port: 8990,
  alertThresholds: [80, 95]
};

// A reset time safely in the future: windows whose resetsAt has PASSED are
// treated as expired (their % is no longer current), so live-looking fixtures
// must always reset in the future regardless of when the tests run.
const FUTURE_RESET = new Date(Date.now() + 3 * 3600000).toISOString();
// And one safely in the past, for the expiry tests themselves.
const PAST_RESET = new Date(Date.now() - 3600000).toISOString();

test('status-writer.buildStatus produces correct contract shape', (t) => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        {
          key: 'five_hour',
          label: '5-hour',
          utilization: 63.5,
          resetsAt: FUTURE_RESET
        }
      ],
      meta: { plan: 'max', model: 'claude-fable-5' }
    },
    codex: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        {
          key: 'primary',
          label: '5-hour',
          utilization: 42.0,
          resetsAt: FUTURE_RESET
        }
      ],
      meta: { plan: 'free', model: 'gpt-4-turbo' }
    }
  };

  const config = {
    ...testConfig,
    providers: {
      claude: { enabled: true },
      codex: { enabled: true }
    },
    menubar: {
      providerLabels: { claude: 'C', codex: 'X' }
    }
  };

  const status = buildStatus({
    config,
    providerStates
  });

  // Check top-level schema
  assert.strictEqual(status.schemaVersion, 1, 'schemaVersion is 1');
  assert.ok(status.generatedAt, 'has generatedAt');
  assert.ok(new Date(status.generatedAt).getTime() > 0, 'generatedAt is valid ISO');
  assert.strictEqual(status.dashboardUrl, 'http://127.0.0.1:8990', 'dashboardUrl correct');
  assert.ok(Array.isArray(status.alerts), 'alerts is array');
  assert.ok(status.menubar, 'has menubar');
  assert.ok(status.menubar.text, 'menubar has text');
  assert.ok(status.menubar.tooltip, 'menubar has tooltip');
  assert.strictEqual(typeof status.menubar.attention, 'boolean', 'menubar.attention is boolean');

  // Check providers shape
  assert.ok(status.providers.claude, 'has claude provider');
  assert.ok(status.providers.codex, 'has codex provider');
  assert.strictEqual(status.providers.claude.ok, true, 'provider.ok is boolean');
  assert.strictEqual(status.providers.claude.stale, false, 'provider.stale is boolean');
  assert.ok(Array.isArray(status.providers.claude.windows), 'provider.windows is array');
  assert.ok(status.providers.claude.windows[0].label, 'window has label');
});

test('status-writer.buildStatus menubar text format', (t) => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 63, resetsAt: FUTURE_RESET }
      ],
      meta: {}
    },
    codex: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'primary', label: '5-hour', utilization: 56, resetsAt: FUTURE_RESET }
      ],
      meta: {}
    }
  };

  const config = {
    ...testConfig,
    providers: {
      claude: { enabled: true },
      codex: { enabled: true }
    },
    menubar: {
      providerLabels: { claude: 'C', codex: 'X' }
    }
  };

  const status = buildStatus({ config, providerStates });

  // Format: "C 63% · X 56%"
  assert.ok(status.menubar.text.includes('C'), 'includes claude label');
  assert.ok(status.menubar.text.includes('X'), 'includes codex label');
  assert.ok(status.menubar.text.includes('63'), 'includes claude percentage');
  assert.ok(status.menubar.text.includes('56'), 'includes codex percentage');
  assert.ok(status.menubar.text.includes('·'), 'includes separator');
});

test('status-writer.buildStatus stale provider renders dash', (t) => {
  const providerStates = {
    claude: {
      ok: false,
      stale: true,
      lastSuccessAt: '2026-07-14T12:00:00Z',  // yesterday
      error: 'auth',
      parseErrors: 0,
      windows: [],
      meta: {}
    }
  };

  const config = {
    ...testConfig,
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });

  // Stale provider should show "C –%"
  assert.ok(status.menubar.text.includes('–%'), 'stale provider shows dash percentage');
});

test('status-writer.buildStatus attention flag at threshold', (t) => {
  // utilization >= 80 should trigger attention
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 80, resetsAt: FUTURE_RESET }
      ],
      meta: {}
    }
  };

  const config = {
    ...testConfig,
    alertThresholds: [80, 95],
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });
  assert.strictEqual(status.menubar.attention, true, 'attention=true at 80%');

  // Below threshold
  const providerStates2 = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 79, resetsAt: FUTURE_RESET }
      ],
      meta: {}
    }
  };

  const status2 = buildStatus({ config, providerStates: providerStates2 });
  assert.strictEqual(status2.menubar.attention, false, 'attention=false below 80%');
});

test('status-writer.buildStatus includes today totals from db', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'status-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Manually insert a daily_rollup for today. Must be the LOCAL day, matching
    // how rollups bucket days — toISOString() would give the UTC day, which is
    // already tomorrow during Pacific evenings and made this test flaky.
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    db.prepare(`
      INSERT INTO daily_rollups (day, provider, model, project, input, output, cache_read, cache_creation, weighted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(day, 'claude', 'claude-haiku', 'test-proj', 100, 200, 50, 25, 50);

    const providerStates = {
      claude: {
        ok: true,
        stale: false,
        lastSuccessAt: new Date().toISOString(),
        error: null,
        parseErrors: 0,
        windows: [
          { key: 'five_hour', label: '5-hour', utilization: 50, resetsAt: FUTURE_RESET }
        ],
        meta: {}
      }
    };

    const config = {
      ...testConfig,
      providers: { claude: { enabled: true } },
      menubar: { providerLabels: { claude: 'C' } }
    };

    const status = buildStatus({ config, providerStates, db });

    // Check today totals
    assert.ok(status.providers.claude.today, 'has today field');
    assert.strictEqual(status.providers.claude.today.input, 100, 'today.input aggregates from db');
    assert.strictEqual(status.providers.claude.today.output, 200, 'today.output aggregates from db');
    assert.strictEqual(status.providers.claude.today.cacheRead, 50, 'today.cacheRead from db');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('status-writer.buildStatus disables provider when not in config', (t) => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 50, resetsAt: FUTURE_RESET }
      ],
      meta: {}
    },
    codex: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'primary', label: '5-hour', utilization: 50, resetsAt: FUTURE_RESET }
      ],
      meta: {}
    }
  };

  const config = {
    ...testConfig,
    providers: {
      claude: { enabled: true },
      codex: { enabled: false }  // disabled
    },
    menubar: { providerLabels: { claude: 'C', codex: 'X' } }
  };

  const status = buildStatus({ config, providerStates });

  // Only claude should appear in menubar
  assert.ok(status.menubar.text.includes('C'), 'enabled provider in menubar');
  assert.ok(!status.menubar.text.includes('X'), 'disabled provider not in menubar');
});

// --- Expired windows (reset time already passed) ---------------------------------
// Real incident 2026-07-16: the statusline snapshot said "5-hour 75%, resets 1:33 PM";
// after 1:33 PM the menu bar kept showing 75% while Claude Code itself showed the NEW
// window at 39%. A window whose resetsAt has passed describes a finished limit period
// and must never be presented as the current percentage.

function expiredClaudeStates(utilization = 75) {
  return {
    claude: {
      ok: true,
      stale: false, // within the staleness horizon — expiry must be enforced independently
      lastSuccessAt: new Date(Date.now() - 10 * 60000).toISOString(),
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization, resetsAt: PAST_RESET }
      ],
      meta: { plan: 'max' }
    }
  };
}

const expiryConfig = {
  ...testConfig,
  providers: { claude: { enabled: true } },
  menubar: { providerLabels: { claude: 'C' } }
};

test('isExpiredWindow: past reset is expired, future/missing is not', () => {
  const now = new Date();
  assert.strictEqual(isExpiredWindow({ resetsAt: PAST_RESET }, now), true, 'past reset expired');
  assert.strictEqual(isExpiredWindow({ resetsAt: FUTURE_RESET }, now), false, 'future reset not expired');
  assert.strictEqual(isExpiredWindow({ resetsAt: null }, now), false, 'no reset time: never expired');
  assert.strictEqual(isExpiredWindow({ resetsAt: 'garbage' }, now), false, 'unparseable: never expired');
});

test('buildStatus marks expired windows and hides their % from the menubar', () => {
  const status = buildStatus({ config: expiryConfig, providerStates: expiredClaudeStates() });

  assert.strictEqual(status.providers.claude.windows[0].expired, true, 'window carries expired=true');
  assert.ok(status.menubar.text.includes('C –%'), `menubar shows dash, got "${status.menubar.text}"`);
  assert.ok(!status.menubar.text.includes('75'), 'old percentage not in menubar text');
  assert.ok(/window reset/i.test(status.menubar.tooltip), `tooltip explains the reset, got "${status.menubar.tooltip}"`);
});

test('buildStatus: expired window never sets the attention flag', () => {
  const status = buildStatus({ config: expiryConfig, providerStates: expiredClaudeStates(97) });
  assert.strictEqual(status.menubar.attention, false, 'no attention from a finished window');
});

test('buildStatus: live window still shows normally alongside an expired one', () => {
  const states = expiredClaudeStates(75);
  states.claude.windows.push({ key: 'seven_day', label: 'Weekly', utilization: 41, resetsAt: FUTURE_RESET });
  const status = buildStatus({ config: expiryConfig, providerStates: states });

  assert.ok(status.menubar.text.includes('C 41%'), `live window's % shown, got "${status.menubar.text}"`);
  assert.strictEqual(status.providers.claude.windows[0].expired, true, 'expired window flagged');
  assert.strictEqual(status.providers.claude.windows[1].expired, false, 'live window not flagged');
});

// --- Window models field (antigravity and other multi-model providers) ------

test('buildStatus: window with models array passes through to output', (t) => {
  const providerStates = {
    antigravity: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        {
          key: 'gemini_bucket',
          label: 'Gemini models',
          utilization: 19,
          resetsAt: FUTURE_RESET,
          models: ['Gemini 3.5 Flash (High)', 'Gemini 3.5 Flash (Low)', 'Gemini 3.1 Pro (Low)'],
        },
      ],
      meta: { plan: 'Google AI Pro' },
    },
  };

  const config = {
    ...testConfig,
    providers: { antigravity: { enabled: true } },
    menubar: { providerLabels: { antigravity: 'A' } },
  };

  const status = buildStatus({ config, providerStates });

  assert.ok(status.providers.antigravity.windows[0].models, 'models field present in output');
  assert.deepStrictEqual(
    status.providers.antigravity.windows[0].models,
    ['Gemini 3.5 Flash (High)', 'Gemini 3.5 Flash (Low)', 'Gemini 3.1 Pro (Low)'],
    'models array preserved exactly'
  );
});

test('buildStatus: window without models field omits it from output', (t) => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        {
          key: 'five_hour',
          label: '5-hour',
          utilization: 50,
          resetsAt: FUTURE_RESET,
        },
      ],
      meta: {},
    },
  };

  const config = {
    ...testConfig,
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } },
  };

  const status = buildStatus({ config, providerStates });

  assert.strictEqual(
    'models' in status.providers.claude.windows[0],
    false,
    'models field absent when not in input'
  );
});

test('buildStatus: menubar text includes antigravity with utilization', (t) => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [{ key: 'five_hour', label: '5-hour', utilization: 45, resetsAt: FUTURE_RESET }],
      meta: {},
    },
    antigravity: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [{ key: 'gemini_bucket', label: 'Gemini models', utilization: 42, resetsAt: FUTURE_RESET }],
      meta: { plan: 'Google AI Pro' },
    },
  };

  const config = {
    ...testConfig,
    providers: {
      claude: { enabled: true },
      antigravity: { enabled: true },
    },
    menubar: { providerLabels: { claude: 'C', antigravity: 'A' } },
  };

  const status = buildStatus({ config, providerStates });

  // Format should be "C 45% · A 42%"
  assert.ok(status.menubar.text.includes('C'), 'includes claude label');
  assert.ok(status.menubar.text.includes('A'), 'includes antigravity label');
  assert.ok(status.menubar.text.includes('45'), 'includes claude percentage');
  assert.ok(status.menubar.text.includes('42'), 'includes antigravity percentage');
  assert.ok(status.menubar.text.includes('·'), 'includes separator');
});
