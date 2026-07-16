// @ts-check
/**
 * collector/advisor/weekly-report.js
 *
 * Generates and retrieves the Sunday weekly habits report. The report
 * summarises the past week's advisor classifications: how many sessions,
 * how many were over-provisioned, estimated savings, and the top time
 * frames from the peak-hours data.
 */

/**
 * Local calendar day (YYYY-MM-DD) for a Date using system-local time.
 * @param {Date} d
 * @returns {string}
 */
function localDay(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Find the most recent Sunday (or today if it is Sunday) as YYYY-MM-DD.
 * @param {Date} [now]
 * @returns {string}
 */
export function currentWeekStart(now) {
  const d = now || new Date();
  const dayOfWeek = d.getDay(); // 0 = Sunday
  const sunday = new Date(d);
  sunday.setDate(d.getDate() - dayOfWeek);
  return localDay(sunday);
}

/**
 * Find the previous week's Sunday.
 * @param {string} currentSunday  YYYY-MM-DD of this week's Sunday.
 * @returns {string}
 */
function previousWeekStart(currentSunday) {
  const parts = currentSunday.split('-').map(Number);
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() - 7);
  return localDay(d);
}

/**
 * Generate the weekly habits report for the week starting at `weekStart`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config  Parsed config.json.
 * @param {object} [opts]
 * @param {string} [opts.weekStart]  Override the week start (default: current week's Sunday).
 * @param {Array<object>} [opts.topTimeFrames]  Pre-fetched peak-hours top frames (optional).
 * @returns {{ weekStart: string, report: object }}
 */
export function generateWeeklyReport(db, config, opts = {}) {
  const weekStart = opts.weekStart || currentWeekStart();
  const parts = weekStart.split('-').map(Number);
  const weekStartDate = new Date(parts[0], parts[1] - 1, parts[2]);
  const weekEndDate = new Date(weekStartDate);
  weekEndDate.setDate(weekStartDate.getDate() + 7);
  const weekEnd = localDay(weekEndDate);

  // Get all sessions that started this week.
  const sessions = db.prepare(
    `SELECT s.session_id, s.provider, s.project, s.turns, s.output, s.input,
            s.cache_creation, s.started_at, s.first_prompt, s.models_json,
            a.actual_model, a.adequate_tier, a.recommended_model,
            a.confidence, a.weighted_used, a.weighted_if_adequate,
            a.reasons_json
       FROM sessions s
       LEFT JOIN advisor_sessions a ON s.session_id = a.session_id
      WHERE s.started_at >= ? AND s.started_at < ?
      ORDER BY s.started_at ASC`
  ).all(weekStart, weekEnd);

  let totalSessions = sessions.length;
  let classified = 0;
  let overProvisioned = 0;
  let potentialSavingsWeighted = 0;
  let weightedUsed = 0;

  /** @type {Array<object>} */
  const topSessions = [];

  for (const s of sessions) {
    if (s.actual_model == null) continue; // not classified
    classified++;
    weightedUsed += Number(s.weighted_used) || 0;

    const savingsWeighted = Math.max(0, (Number(s.weighted_used) || 0) - (Number(s.weighted_if_adequate) || 0));
    if (savingsWeighted > 0) {
      overProvisioned++;
      potentialSavingsWeighted += savingsWeighted;

      let reasons = [];
      try { reasons = JSON.parse(s.reasons_json || '[]'); } catch { /* skip */ }

      topSessions.push({
        session_id: s.session_id,
        provider: s.provider,
        project: s.project,
        actual_model: s.actual_model,
        recommended_model: s.recommended_model,
        reasons,
        savings_weighted: savingsWeighted,
        first_prompt: s.first_prompt || null,
      });
    }
  }

  // Sort by savings descending, take top 5.
  topSessions.sort((a, b) => b.savings_weighted - a.savings_weighted);
  const top5 = topSessions.slice(0, 5);

  // Estimate savings as % of weekly limit. This is approximate — we estimate
  // the weekly limit budget from the total weighted tokens used this week
  // divided by the current utilization. Labeled as approximate everywhere.
  let savingsPctOfWeekly = null;
  try {
    // Get the latest weekly utilization from limit_snapshots.
    const latestWeekly = db.prepare(
      `SELECT utilization FROM limit_snapshots
         WHERE window_key IN ('seven_day', 'primary')
         ORDER BY captured_at DESC, id DESC LIMIT 1`
    ).get();
    if (latestWeekly && Number(latestWeekly.utilization) > 0) {
      // Total weighted this week from daily_rollups.
      const weeklyTotals = db.prepare(
        `SELECT SUM(weighted) as total_weighted FROM daily_rollups
           WHERE day >= ? AND day < ?`
      ).get(weekStart, weekEnd);
      const totalWeighted = Number(weeklyTotals?.total_weighted) || 0;
      const utilPct = Number(latestWeekly.utilization);
      if (totalWeighted > 0 && utilPct > 0) {
        // Estimated weekly budget = totalWeighted / (utilPct / 100)
        const estimatedBudget = totalWeighted / (utilPct / 100);
        savingsPctOfWeekly = Math.round((potentialSavingsWeighted / estimatedBudget) * 100 * 10) / 10;
      }
    }
  } catch {
    // non-fatal — just don't show the %
  }

  // Build the headline.
  let headline = '';
  if (totalSessions === 0) {
    headline = 'No sessions recorded this week yet.';
  } else if (overProvisioned === 0) {
    headline = `${totalSessions} session${totalSessions === 1 ? '' : 's'} this week, all looking well-matched to their models.`;
  } else {
    const savingsPart = savingsPctOfWeekly != null
      ? `, potentially saving about ${savingsPctOfWeekly}% of your weekly limit`
      : '';
    headline = `${totalSessions} session${totalSessions === 1 ? '' : 's'} this week. ${overProvisioned} could have used a lighter model${savingsPart}.`;
  }

  const topTimeFrames = opts.topTimeFrames || [];

  const report = {
    weekStart,
    headline,
    totals: {
      sessions: totalSessions,
      classified,
      overProvisioned,
      weightedUsed,
      potentialSavingsWeighted,
      savingsPctOfWeekly,
    },
    topSessions: top5,
    topTimeFrames,
  };

  // Write to advisor_weekly.
  db.prepare(
    `INSERT OR REPLACE INTO advisor_weekly (week_start, report_json) VALUES (?, ?)`
  ).run(weekStart, JSON.stringify(report));

  return { weekStart, report };
}

/**
 * Read a stored weekly report.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} weekStart  YYYY-MM-DD (Sunday).
 * @returns {object|null}
 */
export function getWeeklyReport(db, weekStart) {
  const row = db.prepare(
    `SELECT report_json FROM advisor_weekly WHERE week_start = ?`
  ).get(weekStart);
  if (!row) return null;
  try {
    return JSON.parse(row.report_json);
  } catch {
    return null;
  }
}

/**
 * Get the current and (optional) last week's reports for the /api/advisor endpoint.
 * Generates the current week's report on the fly if it doesn't exist yet.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @param {object} [opts]
 * @param {Array<object>} [opts.topTimeFrames]  Peak-hours top frames for the current week.
 * @returns {{ currentWeek: object, lastWeek: object|null }}
 */
export function getAdvisorSummary(db, config, opts = {}) {
  const weekStart = currentWeekStart();
  const prevWeekStart = previousWeekStart(weekStart);

  // Always regenerate the current week's report so it's fresh.
  const { report: currentWeek } = generateWeeklyReport(db, config, {
    weekStart,
    topTimeFrames: opts.topTimeFrames || [],
  });

  const lastWeek = getWeeklyReport(db, prevWeekStart);

  return { currentWeek, lastWeek };
}
