// @ts-check
/**
 * collector/advisor/weekly-report.js
 *
 * Generates and retrieves the Sunday weekly habits report: how many sessions,
 * how many could have used lower effort or a better-suited tool, the estimated
 * savings, and the top time frames from the peak-hours data.
 *
 * Every report is computed from the sessions table with the CURRENT rules
 * (rules.js), never from stored advisor rows, so advice written under older
 * rules can never reappear here. Storing the result is a cache: a failed write
 * (for example on a read-only database) does not fail the report.
 */

import { extractFeatures, loadSessionEfforts } from './features.js';
import { classifySession, weightedIfAdvised } from './rules.js';
import { CLAUDE_MODEL, CLAUDE_MODEL_LABEL, ROUTING_ROWS, ROUTING_SOURCE, isSmallerClaudeName } from './routing.js';

/** Most opportunities a report carries. */
const MAX_OPPORTUNITIES = 20;

/** Weekly window per provider, used for the savings-as-share-of-limit estimate. */
const WEEKLY_WINDOW = Object.freeze({ claude: 'seven_day', codex: 'primary' });

/** Below this utilization the share-of-limit estimate is too noisy to show. */
const MIN_UTILIZATION_PCT = 10;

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
 * Estimated savings as a share of ONE provider's weekly limit.
 *
 * Rule (kept simple on purpose; Lane 1 applies the same rule separately):
 *   1. Take that provider's own latest weekly-window snapshot (claude
 *      seven_day, codex primary) captured before `beforeIso`.
 *   2. If its utilization is under 10 percent, return null (too noisy).
 *   3. The window started 7 days before its resets_at. Sum that provider's
 *      weighted tokens (hourly_rollups, local hours) from the window start
 *      up to the snapshot time.
 *   4. Estimated full weekly budget = that sum / (utilization / 100).
 *   5. Share = savingsWeighted / budget, as a percent with one decimal.
 * Never mixes providers. Returns null whenever any input is missing.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} provider
 * @param {number} savingsWeighted
 * @param {string} [beforeIso]  Only snapshots captured before this time (default: now).
 * @returns {number|null}
 */
export function savingsShareOfWeekly(db, provider, savingsWeighted, beforeIso) {
  const windowKey = /** @type {Record<string,string>} */ (WEEKLY_WINDOW)[provider];
  if (!windowKey || !(savingsWeighted > 0)) return null;
  try {
    const snap = db.prepare(
      `SELECT utilization, resets_at, captured_at FROM limit_snapshots
        WHERE provider = ? AND window_key = ? AND captured_at < ?
        ORDER BY captured_at DESC, id DESC LIMIT 1`
    ).get(provider, windowKey, beforeIso || new Date().toISOString());
    if (!snap) return null;
    const util = Number(snap.utilization);
    if (!Number.isFinite(util) || util < MIN_UTILIZATION_PCT) return null;
    const resetsMs = Date.parse(String(snap.resets_at || ''));
    const capturedMs = Date.parse(String(snap.captured_at || ''));
    if (!Number.isFinite(resetsMs) || !Number.isFinite(capturedMs)) return null;
    const start = new Date(resetsMs - 7 * 86400000);
    const end = new Date(capturedMs);
    const startDay = localDay(start);
    const endDay = localDay(end);
    const row = db.prepare(
      `SELECT SUM(weighted) AS w FROM hourly_rollups
        WHERE provider = ?
          AND (day > ? OR (day = ? AND hour >= ?))
          AND (day < ? OR (day = ? AND hour <= ?))`
    ).get(provider, startDay, startDay, start.getHours(), endDay, endDay, end.getHours());
    const used = Number(row && row.w) || 0;
    if (used <= 0) return null;
    const budget = used / (util / 100);
    return Math.round((savingsWeighted / budget) * 1000) / 10;
  } catch {
    return null;
  }
}

/**
 * Generate the weekly habits report for the week starting at `weekStart`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config  Parsed config.json.
 * @param {object} [opts]
 * @param {string} [opts.weekStart]  Override the week start (default: current week's Sunday).
 * @param {Array<object>} [opts.topTimeFrames]  Pre-fetched peak-hours top frames (optional).
 * @param {boolean} [opts.persist]  Store the report in advisor_weekly (default true).
 * @returns {{ weekStart: string, report: object }}
 */
export function generateWeeklyReport(db, config, opts = {}) {
  const weekStart = opts.weekStart || currentWeekStart();
  const parts = weekStart.split('-').map(Number);
  const weekStartDate = new Date(parts[0], parts[1] - 1, parts[2]);
  const weekEndDate = new Date(weekStartDate);
  weekEndDate.setDate(weekStartDate.getDate() + 7);
  const weekEnd = localDay(weekEndDate);

  const sessions = db.prepare(
    `SELECT * FROM sessions
      WHERE started_at >= ? AND started_at < ?
      ORDER BY started_at ASC`
  ).all(weekStart, weekEnd);
  const efforts = loadSessionEfforts(db, sessions.map((s) => String(s.session_id)));

  const totalSessions = sessions.length;
  let classified = 0;
  let weightedUsed = 0;
  /** @type {Record<string, number>} */
  const savingsByProvider = {};
  const adviceCounts = { effort: 0, tool: 0, model: 0 };
  /** @type {Array<any>} */
  const opportunities = [];

  for (const s of sessions) {
    const provider = String(s.provider || '');
    const features = extractFeatures({ ...s, dominant_effort: efforts.get(String(s.session_id)) || null }, config);
    const result = classifySession(features, config, provider);
    if (!result) continue;
    classified++;
    weightedUsed += features.weightedUsed;
    const advice = result.advice;
    if (!advice) continue;

    const ifAdvised = weightedIfAdvised(features, result, config, provider);
    const savings = advice.kind === 'effort' ? null : Math.max(0, features.weightedUsed - ifAdvised);
    if (savings) savingsByProvider[provider] = (savingsByProvider[provider] || 0) + savings;
    adviceCounts[advice.kind]++;

    const item = {
      sessionId: s.session_id,
      provider,
      project: s.project,
      actualModel: features.actualModel,
      actualEffort: features.effort,
      kind: advice.kind,
      recommendedModel: advice.model,
      recommendedLabel: advice.label,
      recommendedEffort: advice.effort,
      jobKind: advice.jobKind,
      routingRow: advice.routingRow,
      source: advice.source,
      savingsWeighted: savings,
      weightedUsed: features.weightedUsed,
      confidence: result.confidence,
      reasons: result.reasons,
      firstPrompt: features.firstPrompt,
    };
    if (dropSmallerClaudeAdvice(item)) opportunities.push(item);
  }

  opportunities.sort((a, b) =>
    ((b.savingsWeighted ?? -1) - (a.savingsWeighted ?? -1)) || (b.weightedUsed - a.weightedUsed));
  const adviceCount = adviceCounts.effort + adviceCounts.tool + adviceCounts.model;
  const potentialSavingsWeighted = Object.values(savingsByProvider).reduce((a, b) => a + b, 0);

  // Share of each provider's own weekly limit (see savingsShareOfWeekly).
  const beforeIso = weekEndDate.getTime() < Date.now() ? weekEndDate.toISOString() : new Date().toISOString();
  /** @type {Record<string, number|null>} */
  const savingsPctByProvider = {};
  for (const p of Object.keys(WEEKLY_WINDOW)) {
    savingsPctByProvider[p] = savingsShareOfWeekly(db, p, savingsByProvider[p] || 0, beforeIso);
  }
  const savingsPctOfWeekly = savingsPctByProvider.claude;

  let headline = '';
  if (totalSessions === 0) {
    headline = 'No sessions recorded this week yet.';
  } else if (adviceCount === 0) {
    headline = `${totalSessions} session${totalSessions === 1 ? '' : 's'} this week, all looking well matched.`;
  } else {
    const savingsPart = savingsPctOfWeekly != null
      ? `, potentially saving about ${savingsPctOfWeekly}% of your Claude weekly limit`
      : '';
    headline = `${totalSessions} session${totalSessions === 1 ? '' : 's'} this week. ${adviceCount} could have used lower effort or a better-suited tool${savingsPart}.`;
  }

  const kept = opportunities.slice(0, MAX_OPPORTUNITIES);
  const report = {
    weekStart,
    headline,
    totals: {
      sessions: totalSessions,
      classified,
      overProvisioned: adviceCount,
      adviceCounts,
      weightedUsed,
      potentialSavingsWeighted,
      savingsPctOfWeekly,
      savingsPctByProvider,
    },
    opportunities: kept,
    // Older shape, kept for anything that still reads it.
    topSessions: kept.slice(0, 5).map((o) => ({
      session_id: o.sessionId,
      provider: o.provider,
      project: o.project,
      actual_model: o.actualModel,
      recommended_model: o.recommendedModel,
      reasons: o.reasons,
      savings_weighted: o.savingsWeighted || 0,
      first_prompt: o.firstPrompt || null,
    })),
    topTimeFrames: opts.topTimeFrames || [],
    routing: routingSummary(config),
  };

  if (opts.persist !== false) {
    try {
      db.prepare(
        `INSERT OR REPLACE INTO advisor_weekly (week_start, report_json) VALUES (?, ?)`
      ).run(weekStart, JSON.stringify(report));
    } catch {
      // Storing is a cache only; a read-only database still gets its report.
    }
  }

  return { weekStart, report };
}

/**
 * The routing-table rows the Advisor uses, for the tab's guidance table and
 * calculator. Read from the single constant in routing.js.
 * @param {any} config
 */
export function routingSummary(config) {
  const ladder = (config && config.modelLadders && config.modelLadders.codex) || {};
  return {
    source: ROUTING_SOURCE,
    claudeModel: CLAUDE_MODEL,
    claudeModelLabel: CLAUDE_MODEL_LABEL,
    rows: ROUTING_ROWS,
    codexImplementation: ladder.T1 || null,
  };
}

/**
 * Belt and braces for the API read path: drop any item whose recommendation
 * names a Claude model other than Opus 5.5 (rows written by older rules).
 * @template {Record<string, any>} T
 * @param {T} item
 * @returns {T|null}
 */
export function dropSmallerClaudeAdvice(item) {
  if (!item) return null;
  const rec = item.recommendedModel != null ? item.recommendedModel : item.recommended_model;
  return isSmallerClaudeName(rec) ? null : item;
}

/**
 * Clean a stored report for display: remove smaller-Claude advice and the old
 * "lighter model" wording.
 * @param {any} report
 * @returns {any}
 */
export function sanitizeReport(report) {
  if (!report || typeof report !== 'object') return report;
  const out = { ...report };
  if (Array.isArray(out.opportunities)) out.opportunities = out.opportunities.filter((o) => dropSmallerClaudeAdvice(o));
  if (Array.isArray(out.topSessions)) out.topSessions = out.topSessions.filter((o) => dropSmallerClaudeAdvice(o));
  if (typeof out.headline === 'string') {
    out.headline = out.headline.replace('could have used a lighter model', 'could have used lower effort or a better-suited tool');
  }
  return out;
}

/**
 * Read a stored weekly report (sanitized).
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
    return sanitizeReport(JSON.parse(String(row.report_json)));
  } catch {
    return null;
  }
}

/**
 * Current and last week's reports for the /api/advisor endpoint. Both are
 * recomputed under the current rules (so last week never shows advice from
 * older rules) and stored when the database allows it.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @param {object} [opts]
 * @param {Array<object>} [opts.topTimeFrames]  Peak-hours top frames for the current week.
 * @param {boolean} [opts.persist]  Store the reports (default true).
 * @returns {{ currentWeek: object, lastWeek: object|null }}
 */
export function getAdvisorSummary(db, config, opts = {}) {
  const weekStart = currentWeekStart();
  const prevWeekStart = previousWeekStart(weekStart);

  const { report: currentWeek } = generateWeeklyReport(db, config, {
    weekStart,
    topTimeFrames: opts.topTimeFrames || [],
    persist: opts.persist,
  });

  /** @type {any} */
  const stored = getWeeklyReport(db, prevWeekStart);
  const { report: lastWeek } = generateWeeklyReport(db, config, {
    weekStart: prevWeekStart,
    topTimeFrames: (stored && stored.topTimeFrames) || [],
    persist: opts.persist,
  });

  return { currentWeek: sanitizeReport(currentWeek), lastWeek: sanitizeReport(lastWeek) };
}
