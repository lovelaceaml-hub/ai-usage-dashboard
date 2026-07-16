// @ts-check
/**
 * The Sunday weekly habits report. Summarizes one completed local week
 * (Sunday..Saturday): how much weighted usage each provider burned, the top-5
 * over-provisioned sessions and what right-sizing them would have saved, and
 * the week's top time frames (same aggregation as /api/peak-hours, per plan).
 *
 * Savings are shown as weighted tokens AND as "~N% of your weekly limit". The
 * percentage is CALIBRATED WEEKLY and approximate: the week's total weighted
 * tokens are matched against the peak weekly-window utilization the provider
 * reported that week, giving "weighted tokens per 1% of limit". Labeled
 * approximate everywhere it appears.
 */

import { providerPeakHoursForRange } from '../lib/peak-hours.js';

/** Which limit_snapshots window key is "the weekly limit" per provider. */
const WEEKLY_WINDOW_KEYS = { claude: 'seven_day', codex: 'primary' };

/**
 * Local calendar day (YYYY-MM-DD) of a Date, system-local (matches db.js).
 * @param {Date} d
 * @returns {string}
 */
function localDayOf(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Parse a local YYYY-MM-DD into a local-midnight Date.
 * @param {string} dayStr
 * @returns {Date}
 */
function localDayToDate(dayStr) {
  const [y, m, d] = String(dayStr).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/**
 * The local Sunday (YYYY-MM-DD) on or before the given date.
 * @param {Date} d
 * @returns {string}
 */
export function weekStartOf(d) {
  const local = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  local.setDate(local.getDate() - local.getDay());
  return localDayOf(local);
}

/**
 * Week start of the most recent COMPLETED week: the Sunday a full seven days
 * before the current week's Sunday.
 * @param {Date} [now]
 * @returns {string}
 */
export function latestCompletedWeekStart(now = new Date()) {
  const thisWeek = localDayToDate(weekStartOf(now));
  thisWeek.setDate(thisWeek.getDate() - 7);
  return localDayOf(thisWeek);
}

/**
 * Weekly calibration for one provider over a local-day range: how many weighted
 * tokens corresponded to 1% of the weekly limit that week. Approximate by
 * design (snapshot timestamps are UTC, the range is local days; the slop is
 * far smaller than the heuristic's own error bars). Null when the week has no
 * usage or no weekly-window snapshots to calibrate against.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} provider
 * @param {string} firstDay YYYY-MM-DD local, inclusive
 * @param {string} lastDay  YYYY-MM-DD local, inclusive
 * @returns {{weightedTotal:number, peakUtilization:number, weightedPerPct:number}|null}
 */
export function weeklyCalibration(db, provider, firstDay, lastDay) {
  const totalRow = db
    .prepare(
      `SELECT SUM(weighted) AS weighted FROM daily_rollups
        WHERE provider = ? AND day >= ? AND day <= ?`
    )
    .get(provider, firstDay, lastDay);
  const weightedTotal = Number(totalRow && totalRow.weighted) || 0;
  if (weightedTotal <= 0) return null;

  const windowKey = WEEKLY_WINDOW_KEYS[provider];
  if (!windowKey) return null;
  const utilRow = db
    .prepare(
      `SELECT MAX(utilization) AS peak FROM limit_snapshots
        WHERE provider = ? AND window_key = ?
          AND captured_at >= ? AND captured_at < ?`
    )
    .get(provider, windowKey, `${firstDay}T00:00:00`, `${lastDay}T23:59:59.999Z`);
  const peakUtilization = Number(utilRow && utilRow.peak) || 0;
  if (peakUtilization <= 0) return null;

  return {
    weightedTotal,
    peakUtilization,
    weightedPerPct: weightedTotal / peakUtilization,
  };
}

/**
 * Savings expressed as an approximate % of the weekly limit, or null without
 * calibration.
 * @param {number} savings weighted tokens
 * @param {{weightedPerPct:number}|null} calibration
 * @returns {number|null}
 */
function savingsPct(savings, calibration) {
  if (!calibration || !(calibration.weightedPerPct > 0)) return null;
  return Math.round((savings / calibration.weightedPerPct) * 10) / 10;
}

/**
 * Generate (and store) the weekly report for the week starting at `weekStart`
 * (local Sunday). Regenerating replaces the stored row — idempotent.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config Parsed config.json.
 * @param {{weekStart?: string, now?: Date}} [opts]
 * @returns {object} The report (also stored as JSON in advisor_weekly).
 */
export function generateWeeklyReport(db, config, { weekStart, now = new Date() } = {}) {
  const start = weekStart || latestCompletedWeekStart(now);
  const endDate = localDayToDate(start);
  endDate.setDate(endDate.getDate() + 6);
  const lastDay = localDayOf(endDate);

  const enabled = Object.keys((config && config.providers) || {}).filter(
    (p) => config.providers[p] && config.providers[p].enabled
  );

  // Per-provider usage, calibration, and the week's own top time frames.
  /** @type {Record<string, any>} */
  const providers = {};
  for (const name of enabled) {
    const calibration = weeklyCalibration(db, name, start, lastDay);
    const peak = providerPeakHoursForRange(db, name, start, lastDay);
    providers[name] = {
      weightedTotal: calibration ? calibration.weightedTotal : sumWeighted(db, name, start, lastDay),
      peakUtilization: calibration ? calibration.peakUtilization : null,
      weightedPerPct: calibration ? calibration.weightedPerPct : null,
      topTimeFrames: peak.topFrames.map((f) => ({
        label: f.label,
        shareOfWeek: f.shareOfWeek,
      })),
    };
  }

  // Sessions that STARTED inside the week (local days), with their verdicts.
  // The generous UTC bounds + local-day filter mirror the rollup pass.
  const loBound = new Date(localDayToDate(start).getTime() - 24 * 3600000).toISOString();
  const hiBound = new Date(localDayToDate(lastDay).getTime() + 48 * 3600000).toISOString();
  const rows = db
    .prepare(
      `SELECT s.session_id, s.provider, s.project, s.started_at, s.turns,
              s.first_prompt,
              a.actual_model, a.adequate_tier, a.recommended_model, a.confidence,
              a.weighted_used, a.weighted_if_adequate, a.reasons_json
         FROM sessions s
         JOIN advisor_sessions a ON a.session_id = s.session_id
        WHERE s.started_at >= ? AND s.started_at < ?`
    )
    .all(loBound, hiBound)
    .filter((r) => {
      const day = localDayOf(new Date(r.started_at));
      return day >= start && day <= lastDay;
    });

  let totalSavings = 0;
  const overProvisioned = [];
  for (const r of rows) {
    const savings = (Number(r.weighted_used) || 0) - (Number(r.weighted_if_adequate) || 0);
    if (savings <= 0) continue;
    totalSavings += savings;
    let reasons = [];
    try {
      reasons = JSON.parse(r.reasons_json || '[]');
    } catch {
      reasons = [];
    }
    const cal = providers[r.provider]
      ? { weightedPerPct: providers[r.provider].weightedPerPct }
      : null;
    overProvisioned.push({
      sessionId: r.session_id,
      provider: r.provider,
      project: r.project,
      startedAt: r.started_at,
      firstPrompt: r.first_prompt,
      actualModel: r.actual_model,
      recommendedModel: r.recommended_model,
      adequateTier: r.adequate_tier,
      confidence: r.confidence,
      reasons,
      weightedUsed: Number(r.weighted_used) || 0,
      savings,
      savingsPctOfWeeklyLimit: savingsPct(savings, cal && cal.weightedPerPct ? cal : null),
    });
  }
  overProvisioned.sort((a, b) => b.savings - a.savings);
  const topSessions = overProvisioned.slice(0, 5);

  const headline = buildHeadline({
    classifiedCount: rows.length,
    overProvisionedCount: overProvisioned.length,
    totalSavings,
    top: topSessions[0] || null,
    providers,
  });

  const report = {
    weekStart: start,
    weekEnd: lastDay,
    generatedAt: now.toISOString(),
    headline,
    classifiedCount: rows.length,
    overProvisionedCount: overProvisioned.length,
    totalSavings,
    topSessions,
    providers,
  };

  db.prepare('INSERT OR REPLACE INTO advisor_weekly (week_start, report_json) VALUES (?, ?)').run(
    start,
    JSON.stringify(report)
  );
  return report;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} provider
 * @param {string} firstDay
 * @param {string} lastDay
 * @returns {number}
 */
function sumWeighted(db, provider, firstDay, lastDay) {
  const row = db
    .prepare(
      `SELECT SUM(weighted) AS weighted FROM daily_rollups
        WHERE provider = ? AND day >= ? AND day <= ?`
    )
    .get(provider, firstDay, lastDay);
  return Number(row && row.weighted) || 0;
}

/**
 * Plain-English one-liner for the top of the report. Always mentions the top
 * time frames when a provider has them (the plan's peak-hours tie-in).
 * @param {{classifiedCount:number, overProvisionedCount:number, totalSavings:number,
 *          top:(any|null), providers:Record<string, any>}} p
 * @returns {string}
 */
function buildHeadline({ classifiedCount, overProvisionedCount, totalSavings, top, providers }) {
  const parts = [];
  if (classifiedCount === 0) {
    parts.push('No sessions big enough to judge this week.');
  } else if (overProvisionedCount === 0 || totalSavings <= 0) {
    parts.push(
      `All ${classifiedCount} classified ${classifiedCount === 1 ? 'session' : 'sessions'} looked right-sized this week — nothing to save.`
    );
  } else {
    const savingsK = Math.round(totalSavings / 1000);
    const pct = top && top.savingsPctOfWeeklyLimit != null ? top.savingsPctOfWeeklyLimit : null;
    parts.push(
      `${overProvisionedCount} of ${classifiedCount} sessions could have used a lighter model — roughly ${savingsK}k weighted tokens on the table${
        pct != null ? `, the biggest alone about ${pct}% of your weekly limit (approximate)` : ''
      }.`
    );
  }

  const frameBits = [];
  for (const [name, p] of Object.entries(providers)) {
    const f = p.topTimeFrames && p.topTimeFrames[0];
    if (f) {
      frameBits.push(
        `${name === 'claude' ? 'Claude' : name === 'codex' ? 'Codex' : name} usage peaked ${f.label} (${Math.round((f.shareOfWeek || 0) * 100)}% of the week)`
      );
    }
  }
  if (frameBits.length) parts.push(`${frameBits.join('; ')}.`);
  return parts.join(' ');
}

/**
 * The most recent stored weekly report, parsed, or null.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {object|null}
 */
export function getLatestWeeklyReport(db) {
  const row = db
    .prepare('SELECT week_start, report_json FROM advisor_weekly ORDER BY week_start DESC LIMIT 1')
    .get();
  if (!row) return null;
  try {
    return JSON.parse(row.report_json);
  } catch {
    return null;
  }
}

/**
 * Generate the latest completed week's report if it hasn't been stored yet and
 * the week actually has data. Called on daemon start and hourly — cheap no-op
 * once the row exists.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @param {{now?: Date}} [opts]
 * @returns {object|null} The newly generated report, or null if nothing to do.
 */
export function maybeGenerateWeeklyReport(db, config, { now = new Date() } = {}) {
  const start = latestCompletedWeekStart(now);
  const existing = db
    .prepare('SELECT week_start FROM advisor_weekly WHERE week_start = ?')
    .get(start);
  if (existing) return null;

  const endDate = localDayToDate(start);
  endDate.setDate(endDate.getDate() + 6);
  const lastDay = localDayOf(endDate);
  const hasData = db
    .prepare('SELECT 1 AS x FROM daily_rollups WHERE day >= ? AND day <= ? LIMIT 1')
    .get(start, lastDay);
  if (!hasData) return null;

  return generateWeeklyReport(db, config, { weekStart: start, now });
}
