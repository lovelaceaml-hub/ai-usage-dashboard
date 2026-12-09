import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { buildStatus, isExpiredWindow, detectSuspectWindows } from '../collector/lib/status-writer.js';
import { openDb, recordSnapshots, upsertEvents } from '../collector/lib/db.js';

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

test('buildStatus: antigravity menubar figure uses gemini_bucket even when claude_gpt_bucket has higher utilization', (t) => {
  // Anthony wants Gemini treated as the primary Antigravity number everywhere,
  // including the menubar "A %" figure — even when the Claude/GPT pool is more
  // exhausted. The attention flag must still key off the true max (claude_gpt_bucket
  // here), so an exhausted Claude/GPT pool still raises a warning even though the bar
  // shows Gemini's lower number.
  const providerStates = {
    antigravity: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'gemini_bucket', label: 'Gemini models', utilization: 19, resetsAt: FUTURE_RESET },
        { key: 'claude_gpt_bucket', label: 'Claude & GPT models', utilization: 96, resetsAt: FUTURE_RESET },
      ],
      meta: {},
    },
  };

  const config = {
    ...testConfig,
    providers: { antigravity: { enabled: true } },
    menubar: { providerLabels: { antigravity: 'A' } },
  };

  const status = buildStatus({ config, providerStates });

  assert.ok(status.menubar.text.includes('A 19%'), 'menubar bar shows gemini_bucket utilization, not the max');
  assert.strictEqual(status.menubar.attention, true, 'attention flag still fires off the true max (claude_gpt_bucket)');
});

// Since 2026-11-16 (6397d05) the bar shows only the most restrictive live Gemini
// pool and never another model family; the Swift fixture (tests/toolbar/main.swift,
// noGemini) pins the same rule. With no live Gemini pool the bar shows no number.
test('buildStatus: antigravity menubar shows no number when no live gemini window exists', (t) => {
  const providerStates = {
    antigravity: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [{ key: 'claude_gpt_bucket', label: 'Claude & GPT models', utilization: 55, resetsAt: FUTURE_RESET }],
      meta: {},
    },
  };

  const config = {
    ...testConfig,
    providers: { antigravity: { enabled: true } },
    menubar: { providerLabels: { antigravity: 'A' } },
  };

  const status = buildStatus({ config, providerStates });

  assert.ok(status.menubar.text.includes('A –%'), 'no Gemini pool: unknown, not the Claude & GPT pool');
  assert.ok(!status.menubar.text.includes('A 55%'), 'never shows another model family as the headline');
});

// --- Antigravity state_vscdb staleness semantics -----
// Antigravity quota only advances while the IDE is running, so a closed IDE's last
// cached snapshot (source: state_vscdb) is the TRUE current state, not stale data.
// collector/main.js sets lastSuccessAt to the read time for this source (see
// collector/providers/antigravity.js collectLimits), so a snapshot hours old must
// still show its real percentage here, not "–%". The file's own capture time is
// carried separately as meta.snapshotAt for an honest "as of" tooltip note.

test('buildStatus: antigravity state_vscdb snapshot with a FUTURE reset shows the real percentage, not stale', (t) => {
  const providerStates = {
    antigravity: {
      ok: true,
      stale: false, // computed upstream from lastSuccessAt = read time, so not stale
      lastSuccessAt: new Date().toISOString(), // read time, per the vscdb fix
      error: null,
      parseErrors: 0,
      source: 'state_vscdb',
      windows: [{ key: 'gemini_bucket', label: 'Gemini models', utilization: 32, resetsAt: FUTURE_RESET }],
      meta: { plan: null, snapshotAt: new Date(Date.now() - 3 * 3600000).toISOString() }, // file is 3h old
    },
  };

  const config = {
    ...testConfig,
    providers: { antigravity: { enabled: true } },
    menubar: { providerLabels: { antigravity: 'A' } },
  };

  const status = buildStatus({ config, providerStates });

  assert.strictEqual(status.providers.antigravity.stale, false, 'not marked stale despite an old snapshot file');
  assert.ok(status.menubar.text.includes('A 32%'), 'menubar shows the real Gemini percentage, not –%');
  assert.ok(!status.menubar.text.includes('–%'), 'menubar does not show the blank placeholder');
  assert.strictEqual(status.providers.antigravity.snapshotAt, providerStates.antigravity.meta.snapshotAt, 'snapshotAt carried through for honest display');
  assert.ok(status.menubar.tooltip.includes('as of'), 'tooltip notes the honest snapshot time for the vscdb source');
});

test('buildStatus: antigravity state_vscdb snapshot whose window reset has PASSED still shows expired/–%', (t) => {
  // Even with the vscdb staleness fix, a window whose resetsAt has already passed must
  // still be blanked by the existing isExpiredWindow logic — the IDE being closed for
  // that long means we truly have no reading for the new period.
  const providerStates = {
    antigravity: {
      ok: true,
      stale: false,
      lastSuccessAt: new Date().toISOString(),
      error: null,
      parseErrors: 0,
      source: 'state_vscdb',
      windows: [{ key: 'gemini_bucket', label: 'Gemini models', utilization: 32, resetsAt: PAST_RESET }],
      meta: { plan: null, snapshotAt: new Date(Date.now() - 3 * 3600000).toISOString() },
    },
  };

  const config = {
    ...testConfig,
    providers: { antigravity: { enabled: true } },
    menubar: { providerLabels: { antigravity: 'A' } },
  };

  const status = buildStatus({ config, providerStates });

  assert.strictEqual(status.providers.antigravity.windows[0].expired, true, 'window with passed reset is flagged expired');
  assert.ok(status.menubar.text.includes('A –%'), 'menubar shows –% once the window itself has expired, even though the source is not "stale"');
});

// --- Frozen window detection (suspect windows) -----
// Real incident 2026-07-16: statusline showed "5-hour 75%" for 28+ hours with identical
// value across 19 snapshots, while local usage_events kept accumulating. The frozen window
// must be marked suspect: utilization unchanged > 6 hours AND local usage kept happening.

test('status-writer.detectSuspectWindows flags frozen window with recent usage', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'suspect-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Seed limit_snapshots: identical utilization 75.0 every hour for 28 hours
    const baseTime = Date.now() - 28 * 3600000;
    for (let i = 0; i < 28; i++) {
      const capturedAt = new Date(baseTime + i * 3600000).toISOString();
      recordSnapshots(db, 'claude', [
        { key: 'five_hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ], capturedAt);
    }

    // Seed usage_events: recent activity (within last 6 hours)
    const recentEvent = new Date(baseTime + 27.5 * 3600000).toISOString(); // 30 min ago
    upsertEvents(db, [{
      requestId: 'req-1', provider: 'claude', sessionId: 'sess-1', project: 'test',
      model: 'claude-haiku', ts: recentEvent,
      input: 100, output: 50, cacheCreation: 0, cacheRead: 0,
      cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
      reasoningOutput: 0, isSubagent: 0
    }]);

    const config = {
      port: 8990,
      providers: { claude: { frozenAfterHours: 6 } }
    };

    const state = {
      ok: true,
      stale: false,
      lastSuccessAt: new Date(baseTime + 27.9 * 3600000).toISOString(),
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ],
      meta: { plan: 'max' },
      source: 'statusline_file'  // KEY: frozen detection only on statusline source
    };

    const now = new Date(baseTime + 28 * 3600000); // now = 28h after base
    const suspect = detectSuspectWindows(db, 'claude', state, config, now);

    assert.ok(suspect.has('five_hour'), 'five_hour marked suspect: frozen 28h + recent usage');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('status-writer.detectSuspectWindows does NOT flag if no recent usage events', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'suspect-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Seed limit_snapshots: 28 hours, all 75%
    const baseTime = Date.now() - 28 * 3600000;
    for (let i = 0; i < 28; i++) {
      const capturedAt = new Date(baseTime + i * 3600000).toISOString();
      recordSnapshots(db, 'claude', [
        { key: 'five_hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ], capturedAt);
    }

    // NO usage events

    const config = {
      port: 8990,
      providers: { claude: { frozenAfterHours: 6 } }
    };

    const state = {
      ok: true,
      stale: false,
      lastSuccessAt: new Date(baseTime + 27.9 * 3600000).toISOString(),
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ],
      meta: { plan: 'max' },
      source: 'statusline_file'
    };

    const now = new Date(baseTime + 28 * 3600000);
    const suspect = detectSuspectWindows(db, 'claude', state, config, now);

    assert.strictEqual(suspect.size, 0, 'not suspect: frozen but no usage events');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('status-writer.detectSuspectWindows does NOT flag if changed recently (< 6h)', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'suspect-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Seed snapshots: old value (70%) 3 hours ago, new value (75%) for the last 3 hours
    // This means the value changed 3 hours ago, which is WITHIN the 6h threshold
    const baseTime = Date.now();
    const threeHoursAgo = new Date(baseTime - 3 * 3600000).toISOString();
    const twoHoursAgo = new Date(baseTime - 2 * 3600000).toISOString();
    const oneHourAgo = new Date(baseTime - 1 * 3600000).toISOString();

    // Record: 70% at 3h ago, 75% at 2h ago and 1h ago
    recordSnapshots(db, 'claude', [
      { key: 'five_hour', utilization: 70.0, resetsAt: FUTURE_RESET }
    ], threeHoursAgo);

    recordSnapshots(db, 'claude', [
      { key: 'five_hour', utilization: 75.0, resetsAt: FUTURE_RESET }
    ], twoHoursAgo);

    recordSnapshots(db, 'claude', [
      { key: 'five_hour', utilization: 75.0, resetsAt: FUTURE_RESET }
    ], oneHourAgo);

    // Recent usage event (within the "frozen" period from the change, but change is recent)
    upsertEvents(db, [{
      requestId: 'req-1', provider: 'claude', sessionId: 'sess-1', project: 'test',
      model: 'claude-haiku', ts: new Date(baseTime - 30 * 60000).toISOString(),
      input: 100, output: 50, cacheCreation: 0, cacheRead: 0,
      cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
      reasoningOutput: 0, isSubagent: 0
    }]);

    const config = {
      port: 8990,
      providers: { claude: { frozenAfterHours: 6 } }
    };

    const state = {
      ok: true,
      stale: false,
      lastSuccessAt: new Date(baseTime - 10 * 60000).toISOString(),
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ],
      meta: { plan: 'max' },
      source: 'statusline_file'
    };

    const now = new Date(baseTime);
    const suspect = detectSuspectWindows(db, 'claude', state, config, now);

    assert.strictEqual(suspect.size, 0, 'not suspect: changed 3h ago (within 6h threshold)');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('status-writer.detectSuspectWindows ignores non-statusline sources', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'suspect-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Seed frozen data (28h)
    const baseTime = Date.now() - 28 * 3600000;
    for (let i = 0; i < 28; i++) {
      const capturedAt = new Date(baseTime + i * 3600000).toISOString();
      recordSnapshots(db, 'claude', [
        { key: 'five_hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ], capturedAt);
    }

    // Recent usage
    upsertEvents(db, [{
      requestId: 'req-1', provider: 'claude', sessionId: 'sess-1', project: 'test',
      model: 'claude-haiku', ts: new Date(baseTime + 27.5 * 3600000).toISOString(),
      input: 100, output: 50, cacheCreation: 0, cacheRead: 0,
      cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
      reasoningOutput: 0, isSubagent: 0
    }]);

    const config = {
      port: 8990,
      providers: { claude: { frozenAfterHours: 6 } }
    };

    // DIFFERENT source: oauth_api (not statusline_file)
    const state = {
      ok: true,
      stale: false,
      lastSuccessAt: new Date(baseTime + 27.9 * 3600000).toISOString(),
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ],
      meta: { plan: 'max' },
      source: 'oauth_api'  // NOT statusline_file
    };

    const now = new Date(baseTime + 28 * 3600000);
    const suspect = detectSuspectWindows(db, 'claude', state, config, now);

    assert.strictEqual(suspect.size, 0, 'freeze detection skipped for oauth_api source');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('status-writer.buildStatus includes hint for statusline claude', (t) => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ],
      meta: { plan: 'max' },
      source: 'statusline_file'
    }
  };

  const config = {
    port: 8990,
    alertThresholds: [80, 95],
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });

  assert.ok(status.providers.claude.hint, 'hint present');
  assert.ok(status.providers.claude.hint.includes('claude'), 'hint mentions claude (lowercase)');
  assert.ok(status.providers.claude.hint.includes('Terminal'), 'hint mentions Terminal');
  assert.ok(status.providers.claude.hint.includes('claude'), 'hint mentions running claude command');
});

// ---------------------------------------------------------------------------------------
// A Keychain sweep can find the login entry itself present but caught mid refresh (its
// claudeAiOauth block has no accessToken yet, see resolveOauth() in
// collector/providers/claude.js). That is Claude Code's own refresh in progress, not a
// broken sign-in, so neither the hint nor the compact menubar tooltip may say "sign-in
// expired; run claude in Terminal, then /login" for it.
// ---------------------------------------------------------------------------------------

test('status-writer.buildStatus: a mid-refresh Claude login gets neutral wording, not "sign-in expired"', (t) => {
  const providerStates = {
    claude: {
      ok: false,
      stale: true,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: 'auth',
      parseErrors: 0,
      windows: [],
      meta: { plan: 'max', authFailed: false, loginPresentButMidRefresh: true },
      source: 'statusline_file'
    }
  };

  const config = {
    port: 8990,
    alertThresholds: [80, 95],
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });

  assert.ok(status.providers.claude.hint, 'hint present');
  assert.doesNotMatch(status.providers.claude.hint, /expired/i, 'hint never calls this an expired sign-in');
  assert.doesNotMatch(status.providers.claude.hint, /\/login/, 'hint never tells Anthony to /login');
  assert.match(status.providers.claude.hint, /refreshing/i, 'hint explains the refresh in progress');

  assert.ok(status.menubar.tooltip, 'menubar has tooltip');
  assert.doesNotMatch(status.menubar.tooltip, /sign-in expired/, 'tooltip never calls this an expired sign-in');
  assert.doesNotMatch(status.menubar.tooltip, /\/login/, 'tooltip never tells Anthony to /login');
  assert.match(status.menubar.tooltip, /refreshing its login/, 'tooltip explains the refresh in progress');
});

// A mid-refresh streak is only excused for so long: either an authoritative state-file
// signal or the 60-minute bound in collector/providers/claude.js eventually flips
// loginPresentButMidRefresh back to false while authFailed becomes true. When that
// happens the ordinary "sign-in expired" wording must return, not the neutral one.
test('status-writer.buildStatus: once loginPresentButMidRefresh clears, the ordinary "sign-in expired" wording returns', (t) => {
  const providerStates = {
    claude: {
      ok: false,
      stale: true,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: 'auth',
      parseErrors: 0,
      windows: [],
      meta: {
        plan: 'max',
        authFailed: true,
        loginPresentButMidRefresh: false,
        authError: 'login entry has carried no access token for over 60 minutes; Claude Code did not finish refreshing it'
      },
      source: 'statusline_file'
    }
  };

  const config = {
    port: 8990,
    alertThresholds: [80, 95],
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });

  assert.ok(status.providers.claude.hint, 'hint present');
  assert.match(status.providers.claude.hint, /expired/i, 'the ordinary "sign-in expired" wording returns');
  assert.match(status.providers.claude.hint, /\/login/, 'hint tells Anthony to /login again');

  assert.ok(status.menubar.tooltip, 'menubar has tooltip');
  assert.match(status.menubar.tooltip, /sign-in expired/, 'tooltip calls this an expired sign-in again');
});

test('status-writer.buildStatus excludes suspect windows from menubar', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'suspect-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));

    // Create frozen data
    const baseTime = Date.now() - 28 * 3600000;
    for (let i = 0; i < 28; i++) {
      const capturedAt = new Date(baseTime + i * 3600000).toISOString();
      recordSnapshots(db, 'claude', [
        { key: 'five_hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ], capturedAt);
    }

    // Recent usage to trigger suspect flag
    upsertEvents(db, [{
      requestId: 'req-1', provider: 'claude', sessionId: 'sess-1', project: 'test',
      model: 'claude-haiku', ts: new Date(baseTime + 27.5 * 3600000).toISOString(),
      input: 100, output: 50, cacheCreation: 0, cacheRead: 0,
      cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
      reasoningOutput: 0, isSubagent: 0
    }]);

    const providerStates = {
      claude: {
        ok: true,
        stale: false,
        lastSuccessAt: new Date(baseTime + 27.9 * 3600000).toISOString(),
        error: null,
        parseErrors: 0,
        windows: [
          { key: 'five_hour', label: '5-hour', utilization: 75.0, resetsAt: FUTURE_RESET }
        ],
        meta: { plan: 'max' },
        source: 'statusline_file'
      }
    };

    const config = {
      port: 8990,
      alertThresholds: [80, 95],
      providers: { claude: { enabled: true, frozenAfterHours: 6 } },
      menubar: { providerLabels: { claude: 'C' } }
    };

    const now = new Date(baseTime + 28 * 3600000);
    const status = buildStatus({ config, providerStates, db, now });

    // Suspect window should be marked and excluded from menubar
    assert.ok(status.providers.claude.windows[0].suspect, 'window marked suspect');
    assert.ok(status.menubar.text.includes('C –%'), 'menubar shows dash for suspect window');
    assert.ok(!status.menubar.text.includes('75'), '75% not in menubar text');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('status-writer.buildStatus includes credits in output', (t) => {
  const providerStates = {
    antigravity: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'gemini_bucket', label: 'Gemini models', utilization: 42, resetsAt: FUTURE_RESET }
      ],
      meta: {
        plan: 'Google AI Pro',
        credits: {
          prompt: { available: 500, monthly: 50000 },
          flow: { available: 100, monthly: 150000 }
        }
      }
    }
  };

  const config = {
    port: 8990,
    alertThresholds: [80, 95],
    providers: { antigravity: { enabled: true } },
    menubar: { providerLabels: { antigravity: 'A' } }
  };

  const status = buildStatus({ config, providerStates });

  assert.ok(status.providers.antigravity.credits, 'credits present in output');
  assert.ok(status.providers.antigravity.credits.prompt, 'prompt credits present');
  assert.strictEqual(status.providers.antigravity.credits.prompt.available, 500, 'prompt available correct');
  assert.strictEqual(status.providers.antigravity.credits.prompt.monthly, 50000, 'prompt monthly correct');
  assert.ok(status.providers.antigravity.credits.flow, 'flow credits present');
  // Menubar should NOT be affected by 99% monthly credits
  assert.ok(status.menubar.text.includes('A 42%'), 'menubar shows 5-hour utilization, not monthly credits');
  assert.ok(!status.menubar.text.includes('99%'), 'menubar does not show monthly percent');
});

test('status-writer.buildStatus windows carry precomputed resetsFriendly/resetsCountdown', (t) => {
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
    }
  };

  const config = {
    ...testConfig,
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });
  const win = status.providers.claude.windows[0];

  assert.ok(win.resetsFriendly, 'resetsFriendly present');
  assert.match(win.resetsFriendly, /today|tomorrow|[A-Z][a-z]{2}/, 'resetsFriendly reads as a friendly time');
  assert.ok(win.resetsCountdown, 'resetsCountdown present');
  assert.match(win.resetsCountdown, /^in \d+h \d+m$|^in \d+m$/, 'resetsCountdown reads like "in 2h 15m" or "in 45m"');
});

test('status-writer.buildStatus: past resetsAt yields null resetsCountdown but keeps resetsFriendly', (t) => {
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 63, resetsAt: PAST_RESET }
      ],
      meta: {}
    }
  };

  const config = {
    ...testConfig,
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });
  const win = status.providers.claude.windows[0];

  assert.strictEqual(win.resetsCountdown, null, 'no countdown for a reset already in the past');
  assert.ok(win.resetsFriendly, 'resetsFriendly still present (absolute time is honest regardless of expiry)');
});

test('status-writer.buildStatus: null resetsAt yields null for both reset strings', (t) => {
  // Claude's statusline fallback deliberately drops fabricated reset times
  // (providers/claude.js isFabricatedReset), so a live window with utilization
  // but no reset time is a normal state. The menu bar renders "No reset time
  // yet" off the back of these nulls, so they must not become strings.
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 42, resetsAt: null }
      ],
      meta: {}
    }
  };

  const config = {
    ...testConfig,
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const win = buildStatus({ config, providerStates }).providers.claude.windows[0];

  assert.strictEqual(win.resetsAt, null, 'resetsAt stays null');
  assert.strictEqual(win.resetsFriendly, null, 'no fabricated absolute time');
  assert.strictEqual(win.resetsCountdown, null, 'no fabricated countdown');
  assert.strictEqual(win.utilization, 42, 'the usage number is still reported');
});

test('status-writer.buildStatus menubar title segment includes a compact soonest-reset countdown', (t) => {
  const soonReset = new Date(Date.now() + (2 * 3600000 + 15 * 60000)).toISOString(); // in 2h15m
  const providerStates = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-07-15T12:00:00Z',
      error: null,
      parseErrors: 0,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 63, resetsAt: soonReset }
      ],
      meta: {}
    }
  };

  const config = {
    ...testConfig,
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  const status = buildStatus({ config, providerStates });

  // Format: "C 63% ↻2h15m" — compact, hours+minutes glued together under 24h.
  assert.match(status.menubar.text, /^C 63% ↻2h1[45]m$/, 'title segment includes compact countdown');
  assert.ok(status.menubar.tooltip.includes('in 2h 1'), 'tooltip includes the word-form countdown too');
});

test('status-writer.buildStatus menubar title segment omits countdown for suspect windows', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'suspect-title-test-'));
  try {
    const db = openDb(join(tmpDir, 'test.db'));
    const baseTime = Date.now() - 28 * 3600000;
    for (let i = 0; i < 28; i++) {
      const capturedAt = new Date(baseTime + i * 3600000).toISOString();
      recordSnapshots(db, 'claude', [
        { key: 'five_hour', utilization: 75.0, resetsAt: FUTURE_RESET }
      ], capturedAt);
    }
    upsertEvents(db, [{
      requestId: 'req-1', provider: 'claude', sessionId: 'sess-1', project: 'test',
      model: 'claude-haiku', ts: new Date(baseTime + 27.5 * 3600000).toISOString(),
      input: 100, output: 50, cacheCreation: 0, cacheRead: 0,
      cacheCreation1h: 0, cacheCreation5m: 0, webSearch: 0, webFetch: 0,
      reasoningOutput: 0, isSubagent: 0
    }]);

    const providerStates = {
      claude: {
        ok: true,
        stale: false,
        lastSuccessAt: new Date(baseTime + 27.9 * 3600000).toISOString(),
        error: null,
        parseErrors: 0,
        windows: [
          { key: 'five_hour', label: '5-hour', utilization: 75.0, resetsAt: FUTURE_RESET }
        ],
        meta: { plan: 'max' },
        source: 'statusline_file'
      }
    };

    const config = {
      port: 8990,
      alertThresholds: [80, 95],
      providers: { claude: { enabled: true, frozenAfterHours: 6 } },
      menubar: { providerLabels: { claude: 'C' } }
    };

    const now = new Date(baseTime + 28 * 3600000);
    const status = buildStatus({ config, providerStates, db, now });

    assert.ok(!status.menubar.text.includes('↻'), 'no fabricated countdown when the only window is suspect');

    db.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// --- Codex Primary vs Spark Menubar Indicator tests -------------------------

test('status-writer.buildStatus: codex primary indicator uses main Codex quota and ignores Spark window', () => {
  // Case 1: Main Codex = 0% available (100% utilization), Spark = 100% available (0% utilization)
  const case1States = {
    codex: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-08-07T12:00:00Z',
      windows: [
        { key: 'primary', label: 'Weekly', utilization: 100, resetsAt: FUTURE_RESET },
        { key: 'spark', label: 'Weekly GPT-5.3 Codex Spark', utilization: 0, resetsAt: FUTURE_RESET }
      ]
    }
  };
  const config = {
    ...testConfig,
    providers: { codex: { enabled: true } },
    menubar: { providerLabels: { codex: 'X' } }
  };
  const status1 = buildStatus({ config, providerStates: case1States });
  assert.ok(status1.menubar.text.includes('X 100%'), `main 100% utilization (0% available) shown: got "${status1.menubar.text}"`);
  assert.strictEqual(status1.providers.codex.windows.length, 2, 'both main and spark windows remain tracked in status.json');

  // Case 2: Main Codex = 60% available (40% utilization), Spark = 100% available (0% utilization)
  const case2States = {
    codex: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-08-07T12:00:00Z',
      windows: [
        { key: 'primary', label: 'Weekly', utilization: 40, resetsAt: FUTURE_RESET },
        { key: 'spark', label: 'Weekly GPT-5.3 Codex Spark', utilization: 0, resetsAt: FUTURE_RESET }
      ]
    }
  };
  const status2 = buildStatus({ config, providerStates: case2States });
  assert.ok(status2.menubar.text.includes('X 40%'), `main 40% utilization (60% available) shown: got "${status2.menubar.text}"`);

  // Case 3: Main Codex = 100% available (0% utilization), Spark = 20% available (80% utilization)
  const case3States = {
    codex: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-08-07T12:00:00Z',
      windows: [
        { key: 'primary', label: 'Weekly', utilization: 0, resetsAt: FUTURE_RESET },
        { key: 'spark', label: 'Weekly GPT-5.3 Codex Spark', utilization: 80, resetsAt: FUTURE_RESET }
      ]
    }
  };
  const status3 = buildStatus({ config, providerStates: case3States });
  assert.ok(status3.menubar.text.includes('X 0%'), `main 0% utilization (100% available) shown even when Spark is 80% used: got "${status3.menubar.text}"`);
});

// --- Claude Weekly >= 90% vs 5-Hour Indicator tests -------------------------

test('status-writer.buildStatus: claude shows weekly window once it reaches 90%, otherwise 5-hour', () => {
  const config = {
    ...testConfig,
    providers: { claude: { enabled: true } },
    menubar: { providerLabels: { claude: 'C' } }
  };

  // Case 1: Weekly is 98%, 5-hour is 2% -> shows Weekly (98%)
  const case1 = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-08-18T12:00:00Z',
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 2, resetsAt: FUTURE_RESET },
        { key: 'seven_day', label: 'Weekly', utilization: 98, resetsAt: FUTURE_RESET }
      ]
    }
  };
  const status1 = buildStatus({ config, providerStates: case1 });
  assert.ok(status1.menubar.text.includes('C 98%'), `shows weekly 98% when weekly >= 90%: got "${status1.menubar.text}"`);

  // Case 2: Weekly is 85%, 5-hour is 2% -> shows 5-hour (2%)
  const case2 = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-08-18T12:00:00Z',
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 2, resetsAt: FUTURE_RESET },
        { key: 'seven_day', label: 'Weekly', utilization: 85, resetsAt: FUTURE_RESET }
      ]
    }
  };
  const status2 = buildStatus({ config, providerStates: case2 });
  assert.ok(status2.menubar.text.includes('C 2%'), `shows 5-hour 2% when weekly < 90%: got "${status2.menubar.text}"`);

  // Case 3: Weekly is 85%, 5-hour is 60% -> shows 5-hour (60%)
  const case3 = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-08-18T12:00:00Z',
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 60, resetsAt: FUTURE_RESET },
        { key: 'seven_day', label: 'Weekly', utilization: 85, resetsAt: FUTURE_RESET }
      ]
    }
  };
  const status3 = buildStatus({ config, providerStates: case3 });
  assert.ok(status3.menubar.text.includes('C 60%'), `shows 5-hour 60% when weekly < 90%: got "${status3.menubar.text}"`);

  // Case 4: Weekly is exactly 90%, 5-hour is 10% -> shows Weekly (90%)
  const case4 = {
    claude: {
      ok: true,
      stale: false,
      lastSuccessAt: '2026-08-18T12:00:00Z',
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 10, resetsAt: FUTURE_RESET },
        { key: 'seven_day', label: 'Weekly', utilization: 90, resetsAt: FUTURE_RESET }
      ]
    }
  };
  const status4 = buildStatus({ config, providerStates: case4 });
  assert.ok(status4.menubar.text.includes('C 90%'), `shows weekly 90% at exact threshold: got "${status4.menubar.text}"`);
});

