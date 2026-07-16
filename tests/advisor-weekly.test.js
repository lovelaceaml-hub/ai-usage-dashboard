import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { openDb } from '../collector/lib/db.js';
import {
  generateWeeklyReport,
  maybeGenerateWeeklyReport,
  getLatestWeeklyReport,
  weeklyCalibration,
  weekStartOf,
  latestCompletedWeekStart,
} from '../collector/advisor/weekly-report.js';

const config = {
  providers: { claude: { enabled: true }, codex: { enabled: true } },
  modelWeights: {
    claude: { opus: 5.0, sonnet: 1.0, haiku: 0.25, default: 1.0 },
    codex: { default: 1.0, mini: 0.25 },
  },
  modelLadders: {
    claude: { T1: 'haiku', T2: 'sonnet', T3: 'opus' },
    codex: { T1: 'mini', T2: 'standard', T3: 'sol' },
  },
};

/** Local YYYY-MM-DD for a Date (mirrors the collector's local-day math). */
function localDayOf(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localDayToDate(dayStr) {
  const [y, m, d] = dayStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** The most recent completed local week [Sunday..Saturday], as day strings. */
function completedWeekDays() {
  const start = latestCompletedWeekStart(new Date());
  const days = [];
  const d = localDayToDate(start);
  for (let i = 0; i < 7; i++) {
    days.push(localDayOf(d));
    d.setDate(d.getDate() + 1);
  }
  return days;
}

/** ISO timestamp at local noon of a local day (safely inside the day in any TZ). */
function noonIso(dayStr) {
  const d = localDayToDate(dayStr);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
}

function withDb(fn) {
  const tmp = mkdtempSync(join(os.tmpdir(), 'weekly-test-'));
  const db = openDb(join(tmp, 'test.db'));
  try {
    fn(db);
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Seed one classified session (sessions + advisor_sessions). */
function seedSession(db, { id, provider = 'claude', project = 'proj', startedAt, turns = 5,
  actualModel = 'claude-opus-4-8', adequateTier = 'T1', recommendedModel = 'haiku',
  weightedUsed = 10000, weightedIfAdequate = 500, firstPrompt = null }) {
  db.prepare(
    `INSERT INTO sessions (session_id, provider, project, started_at, ended_at, turns, first_prompt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, provider, project, startedAt, startedAt, turns, firstPrompt);
  db.prepare(
    `INSERT INTO advisor_sessions
       (session_id, actual_model, adequate_tier, recommended_model, confidence,
        weighted_used, weighted_if_adequate, reasons_json, classified_at)
       VALUES (?, ?, ?, ?, 'medium', ?, ?, '["seeded reason for the test"]', ?)`
  ).run(id, actualModel, adequateTier, recommendedModel, weightedUsed, weightedIfAdequate, startedAt);
}

test('weekStartOf / latestCompletedWeekStart: Sundays, local days', () => {
  const start = weekStartOf(new Date());
  assert.match(start, /^\d{4}-\d{2}-\d{2}$/);
  assert.strictEqual(localDayToDate(start).getDay(), 0, 'week starts on Sunday');

  const completed = latestCompletedWeekStart(new Date());
  assert.strictEqual(localDayToDate(completed).getDay(), 0);
  const diffDays = Math.round(
    (localDayToDate(start).getTime() - localDayToDate(completed).getTime()) / 86400000
  );
  assert.strictEqual(diffDays, 7, 'completed week is exactly one week back');
});

test('weeklyCalibration: weighted tokens per 1% of the weekly limit', () => {
  withDb((db) => {
    const days = completedWeekDays();
    // 10,000 weighted tokens over the week...
    db.prepare(
      `INSERT INTO daily_rollups (day, provider, model, project, input, output, cache_read, cache_creation, weighted)
         VALUES (?, 'claude', 'claude-opus-4-8', 'proj', 0, 0, 0, 0, 10000)`
    ).run(days[2]);
    // ...and the weekly window peaked at 50% during that week
    db.prepare(
      `INSERT INTO limit_snapshots (provider, window_key, utilization, resets_at, captured_at)
         VALUES ('claude', 'seven_day', 50, NULL, ?)`
    ).run(noonIso(days[3]));

    const cal = weeklyCalibration(db, 'claude', days[0], days[6]);
    assert.ok(cal, 'calibration exists');
    assert.strictEqual(cal.weightedTotal, 10000);
    assert.strictEqual(cal.peakUtilization, 50);
    assert.strictEqual(cal.weightedPerPct, 200, '10000 weighted / 50% = 200 per 1%');

    // no snapshots -> null
    assert.strictEqual(weeklyCalibration(db, 'codex', days[0], days[6]), null);
  });
});

test('generateWeeklyReport: headline, top-5 savings, time frames, stored row', () => {
  withDb((db) => {
    const days = completedWeekDays();

    // calibration inputs: 20,000 weighted, peak 40% -> 500 weighted per 1%
    db.prepare(
      `INSERT INTO daily_rollups (day, provider, model, project, input, output, cache_read, cache_creation, weighted)
         VALUES (?, 'claude', 'claude-opus-4-8', 'proj', 0, 0, 0, 0, 20000)`
    ).run(days[1]);
    db.prepare(
      `INSERT INTO limit_snapshots (provider, window_key, utilization, resets_at, captured_at)
         VALUES ('claude', 'seven_day', 40, NULL, ?)`
    ).run(noonIso(days[2]));

    // an hourly spike so the report can name a top time frame
    db.prepare(
      `INSERT INTO hourly_rollups (day, hour, provider, tokens, weighted) VALUES (?, 20, 'claude', 9000, 9000)`
    ).run(days[2]);
    db.prepare(
      `INSERT INTO hourly_rollups (day, hour, provider, tokens, weighted) VALUES (?, 9, 'claude', 100, 100)`
    ).run(days[3]);

    // six over-provisioned sessions (only top 5 should be reported) + 1 justified
    for (let i = 0; i < 6; i++) {
      seedSession(db, {
        id: `wk-s${i}`,
        startedAt: noonIso(days[i % 7]),
        weightedUsed: 1000 * (i + 1),
        weightedIfAdequate: 50 * (i + 1),
        firstPrompt: `Task number ${i}`,
      });
    }
    seedSession(db, {
      id: 'wk-justified',
      startedAt: noonIso(days[4]),
      adequateTier: 'T3',
      recommendedModel: 'claude-opus-4-8',
      weightedUsed: 5000,
      weightedIfAdequate: 5000,
    });
    // a session OUTSIDE the week must not count
    const outside = localDayToDate(days[0]);
    outside.setDate(outside.getDate() + 9);
    seedSession(db, {
      id: 'wk-outside',
      startedAt: outside.toISOString(),
      weightedUsed: 99999,
      weightedIfAdequate: 0,
    });

    const report = generateWeeklyReport(db, config, { weekStart: days[0] });

    assert.strictEqual(report.weekStart, days[0]);
    assert.strictEqual(report.weekEnd, days[6]);
    assert.strictEqual(report.classifiedCount, 7, 'six flagged + one justified, outside excluded');
    assert.strictEqual(report.overProvisionedCount, 6);
    assert.strictEqual(report.topSessions.length, 5, 'top five only');
    // sorted by savings desc: wk-s5 saved 6000-300=5700 first
    assert.strictEqual(report.topSessions[0].sessionId, 'wk-s5');
    assert.strictEqual(report.topSessions[0].savings, 5700);
    // savings as % of weekly limit: 5700 / 500-per-pct = 11.4
    assert.strictEqual(report.topSessions[0].savingsPctOfWeeklyLimit, 11.4);

    assert.ok(report.headline.includes('6 of 7 sessions'), `headline counts: ${report.headline}`);
    assert.ok(report.headline.toLowerCase().includes('claude usage peaked'), 'headline names the peak frame');
    assert.ok(report.providers.claude.topTimeFrames.length >= 1);
    assert.ok(report.providers.claude.topTimeFrames[0].label.includes('8-9 PM'), 'hour-20 spike named');

    // stored and retrievable; regeneration replaces, not duplicates
    const stored = getLatestWeeklyReport(db);
    assert.strictEqual(stored.weekStart, days[0]);
    generateWeeklyReport(db, config, { weekStart: days[0] });
    const count = db.prepare('SELECT COUNT(*) AS n FROM advisor_weekly').get();
    assert.strictEqual(Number(count.n), 1, 'regeneration is idempotent');
  });
});

test('generateWeeklyReport: quiet week produces an honest headline', () => {
  withDb((db) => {
    const days = completedWeekDays();
    const report = generateWeeklyReport(db, config, { weekStart: days[0] });
    assert.strictEqual(report.classifiedCount, 0);
    assert.ok(report.headline.includes('No sessions'), report.headline);
  });
});

test('maybeGenerateWeeklyReport: generates once, only when the week has data', () => {
  withDb((db) => {
    // no data at all -> nothing generated
    assert.strictEqual(maybeGenerateWeeklyReport(db, config), null);
    assert.strictEqual(getLatestWeeklyReport(db), null);

    // add data inside the completed week -> generates exactly once
    const days = completedWeekDays();
    db.prepare(
      `INSERT INTO daily_rollups (day, provider, model, project, input, output, cache_read, cache_creation, weighted)
         VALUES (?, 'claude', 'claude-sonnet-5', 'proj', 0, 0, 0, 0, 1234)`
    ).run(days[3]);
    const report = maybeGenerateWeeklyReport(db, config);
    assert.ok(report, 'report generated');
    assert.strictEqual(report.weekStart, days[0]);
    assert.strictEqual(maybeGenerateWeeklyReport(db, config), null, 'second call is a no-op');
  });
});
