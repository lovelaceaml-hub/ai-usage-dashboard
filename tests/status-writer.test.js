import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { buildStatus } from '../collector/lib/status-writer.js';
import { openDb } from '../collector/lib/db.js';

const testConfig = {
  port: 8990,
  alertThresholds: [80, 95]
};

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
          resetsAt: '2026-07-15T23:00:00Z'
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
          resetsAt: '2026-07-15T23:00:00Z'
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
        { key: 'five_hour', label: '5-hour', utilization: 63, resetsAt: '2026-07-15T23:00:00Z' }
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
        { key: 'primary', label: '5-hour', utilization: 56, resetsAt: '2026-07-15T23:00:00Z' }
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
        { key: 'five_hour', label: '5-hour', utilization: 80, resetsAt: '2026-07-15T23:00:00Z' }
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
        { key: 'five_hour', label: '5-hour', utilization: 79, resetsAt: '2026-07-15T23:00:00Z' }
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
          { key: 'five_hour', label: '5-hour', utilization: 50, resetsAt: '2026-07-15T23:00:00Z' }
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
        { key: 'five_hour', label: '5-hour', utilization: 50, resetsAt: '2026-07-15T23:00:00Z' }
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
        { key: 'primary', label: '5-hour', utilization: 50, resetsAt: '2026-07-15T23:00:00Z' }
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
