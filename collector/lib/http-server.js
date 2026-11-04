// @ts-check
/**
 * Minimal dependency-free HTTP server for the collector daemon. Serves the
 * JSON API the dashboard/menubar poll, plus static files from dashboard/.
 * Binds to 127.0.0.1 only — never 0.0.0.0.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { historyDaily, historySnapshots, historyHourly, performanceSummary } from './db.js';
import { backfillHourlyRollups } from './rollups.js';
import { getAdvisorSummary } from '../advisor/weekly-report.js';
import { handleLanePlannerRequest } from './lane-planner-api.js';
import { handleResultsRequest, allowedHosts, checkReadGuard, checkMutationGuard } from '../results/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_DIR = path.resolve(__dirname, '..', '..', 'dashboard');
// The dashboard consumes design/tokens.css + design/components/*/component.css
// directly, so the app and the design system can never drift. Served read-only
// with the same traversal guard + extension whitelist as the dashboard.
const DESIGN_DIR = path.resolve(__dirname, '..', '..', 'design');

// Avoid resolving the full ICU locale table while the LaunchAgent is starting.
// The app's local-day calculations already use the process timezone, and this
// Mac is America/Los_Angeles; an explicit TZ environment value still wins when
// the app is run on another machine.
const TIMEZONE = process.env.TZ || 'America/Los_Angeles';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {object} obj
 */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Serves a file from `baseDir`. Rejects any path that would resolve outside
 * baseDir (no path traversal) and any extension not in CONTENT_TYPES.
 * @param {import('node:http').ServerResponse} res
 * @param {string} baseDir Absolute directory the file must live under.
 * @param {string} rel     Relative path within baseDir (already decoded).
 */
function serveFromDir(res, baseDir, rel) {
  const resolved = path.resolve(baseDir, rel);
  const prefix = baseDir + path.sep;
  if (resolved !== baseDir && !resolved.startsWith(prefix)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = CONTENT_TYPES[ext];
  if (!contentType) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    // no-cache: the browser revalidates every file on every page load, so
    // a merge or revert of dashboard/ never mixes old and new modules
    // (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md, "Release, rollback and caching").
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

/**
 * Serves a file from dashboard/ (resolving "/" to index.html) or, for any
 * `/design/...` request, read-only from the repo's design/ directory.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} pathname
 */
function serveStatic(req, res, pathname) {
  // /design/... maps to the design system directory (tokens + component CSS).
  if (pathname === '/design' || pathname.startsWith('/design/')) {
    let rel;
    try {
      rel = decodeURIComponent(pathname.slice('/design/'.length)) || 'index.html';
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    serveFromDir(res, DESIGN_DIR, rel);
    return;
  }

  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  serveFromDir(res, DASHBOARD_DIR, rel);
}

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Day-of-week (0=Sun..6=Sat) for a local YYYY-MM-DD string. Parsed from its parts
 * as a LOCAL date so the weekday matches the wall-clock day the row was bucketed
 * under (never via Date(string), which would parse as UTC midnight).
 * @param {string} dayStr
 * @returns {number} 0-6, or -1 if unparseable.
 */
function dowOfLocalDay(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayStr || ''));
  if (!m) return -1;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getDay();
}

/**
 * 12-hour clock number for an hour 0-24 (24 => 12, wrapping midnight).
 * @param {number} hour
 * @returns {number} 1-12
 */
function hour12(hour) {
  const h = ((hour % 24) + 24) % 24 % 12;
  return h === 0 ? 12 : h;
}

/**
 * "AM" / "PM" for an hour 0-24.
 * @param {number} hour
 * @returns {string}
 */
function meridiem(hour) {
  return (((hour % 24) + 24) % 24) < 12 ? 'AM' : 'PM';
}

/**
 * Human label for a contiguous heavy block on one day-of-week row.
 * A multi-hour block [start,end] inclusive reads start..end ("Sun 8-11 PM" for
 * hours 20-23); a single-hour block reads start..start+1 ("Tue 4-5 PM" for hour
 * 16) so it names a span rather than "4-4 PM". The meridiem collapses to one
 * suffix when both ends share it.
 * @param {number} dow 0-6
 * @param {number} startHour 0-23
 * @param {number} endHour 0-23 (inclusive)
 * @returns {string}
 */
function frameLabel(dow, startHour, endHour) {
  const dispEnd = endHour === startHour ? startHour + 1 : endHour;
  const sM = meridiem(startHour);
  const eM = meridiem(dispEnd);
  const day = DOW_LABELS[dow] || '?';
  if (sM === eM) {
    return `${day} ${hour12(startHour)}-${hour12(dispEnd)} ${eM}`;
  }
  return `${day} ${hour12(startHour)} ${sM}-${hour12(dispEnd)} ${eM}`;
}

/**
 * Build one provider's peak-hours block from its hourly_rollups rows.
 *   - `tokens` / `weighted`: 7x24 grids (row = day-of-week 0=Sun, col = hour 0-23)
 *   - `topFrames`: up to 5 contiguous heavy blocks, ranked by total weighted.
 *     Heavy = a cell's weighted >= 1.5x the provider's mean NONZERO weighted cell
 *     (a simple, documented heuristic: it surfaces genuine spikes and stays empty
 *     when usage is flat). Blocks are merged within a day-of-week row only (they
 *     never wrap 23->0). shareOfWeek = block weighted / totalWeighted.
 * @param {Array<Record<string, any>>} rows hourly_rollups rows for one provider.
 * @returns {{tokens:number[][], weighted:number[][], totalTokens:number,
 *   totalWeighted:number, topFrames:Array<object>}}
 */
function buildProviderPeakHours(rows) {
  const tokens = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const weighted = Array.from({ length: 7 }, () => new Array(24).fill(0));
  let totalTokens = 0;
  let totalWeighted = 0;

  for (const r of rows) {
    const dow = dowOfLocalDay(r.day);
    const hour = Number(r.hour);
    if (dow < 0 || !(hour >= 0 && hour <= 23)) continue;
    const tk = Number(r.tokens) || 0;
    const wt = Number(r.weighted) || 0;
    tokens[dow][hour] += tk;
    weighted[dow][hour] += wt;
    totalTokens += tk;
    totalWeighted += wt;
  }

  // Threshold = 1.5x the mean of nonzero weighted cells.
  let nonzeroSum = 0;
  let nonzeroCount = 0;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      if (weighted[d][h] > 0) {
        nonzeroSum += weighted[d][h];
        nonzeroCount++;
      }
    }
  }
  const threshold = nonzeroCount > 0 ? 1.5 * (nonzeroSum / nonzeroCount) : Infinity;

  /** @type {Array<{dow:number, startHour:number, endHour:number, label:string, weighted:number, shareOfWeek:number}>} */
  const blocks = [];
  for (let d = 0; d < 7; d++) {
    let start = -1;
    let sum = 0;
    for (let h = 0; h < 24; h++) {
      const heavy = weighted[d][h] >= threshold;
      if (heavy) {
        if (start < 0) {
          start = h;
          sum = 0;
        }
        sum += weighted[d][h];
      }
      const atEnd = h === 23;
      if ((!heavy || atEnd) && start >= 0) {
        const end = heavy && atEnd ? h : h - 1;
        blocks.push({
          dow: d,
          startHour: start,
          endHour: end,
          label: frameLabel(d, start, end),
          weighted: sum,
          shareOfWeek: totalWeighted > 0 ? sum / totalWeighted : 0,
        });
        start = -1;
        sum = 0;
      }
    }
  }

  blocks.sort(
    (a, b) => b.weighted - a.weighted || a.dow - b.dow || a.startHour - b.startHour
  );

  return {
    tokens,
    weighted,
    totalTokens,
    totalWeighted,
    topFrames: blocks.slice(0, 5),
  };
}

/**
 * Build the full /api/peak-hours response for the last `days` local days.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config Parsed config.json.
 * @param {number} days Already-clamped positive integer.
 * @returns {object}
 */
function buildPeakHours(db, config, days) {
  const enabled = Object.keys((config && config.providers) || {}).filter(
    (p) => config.providers[p] && config.providers[p].enabled
  );
  const rows = historyHourly(db, { days });

  /** @type {Record<string, Array<Record<string, any>>>} */
  const byProvider = {};
  for (const name of enabled) byProvider[name] = [];
  for (const r of rows) {
    if (byProvider[r.provider]) byProvider[r.provider].push(r);
  }

  /** @type {Record<string, object>} */
  const providers = {};
  for (const name of enabled) {
    providers[name] = buildProviderPeakHours(byProvider[name]);
  }

  return {
    days,
    timezone: TIMEZONE,
    generatedAt: new Date().toISOString(),
    providers,
    providerPeakWindows: peakWindowsFromConfig(config),
  };
}

/**
 * The configured provider peak windows, echoed to the API. Drops the "comment"
 * documentation key (the config convention used elsewhere, e.g. modelWeights) so
 * the dashboard sees only real {provider: [windows]} entries — currently `{}`
 * because Anthropic removed peak-hour throttling on 2026-05-06.
 * @param {any} config
 * @returns {Record<string, any>}
 */
function peakWindowsFromConfig(config) {
  const src = (config && config.providerPeakWindows) || {};
  /** @type {Record<string, any>} */
  const out = {};
  for (const key of Object.keys(src)) {
    if (key === 'comment') continue;
    out[key] = src[key];
  }
  return out;
}

/**
 * Build the /api/sessions response: recent sessions with their advisor verdicts.
 * Shape matches the dashboard contract exactly (newest first).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} days
 * @param {number} limit  Already clamped to 1..200 by the caller.
 * @returns {object}
 */
function buildSessions(db, days, limit) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const rows = db.prepare(
    `SELECT s.session_id, s.provider, s.project, s.started_at, s.ended_at,
            s.turns, s.models_json, s.output,
            s.tool_calls, s.subagent_count, s.files_edited, s.first_prompt,
            a.actual_model, a.adequate_tier, a.recommended_model,
            a.confidence, a.weighted_used, a.weighted_if_adequate,
            a.reasons_json
       FROM sessions s
       LEFT JOIN advisor_sessions a ON s.session_id = a.session_id
      WHERE s.started_at >= ?
      ORDER BY s.started_at DESC
      LIMIT ?`
  ).all(cutoff, limit);

  const sessionIds = rows.map((r) => r.session_id);
  const speedMap = new Map();
  if (sessionIds.length > 0) {
    try {
      const placeholders = sessionIds.map(() => '?').join(',');
      const speeds = db.prepare(
        `SELECT session_id, AVG(output_tokens_per_sec) as avg_tps
           FROM turn_metrics
          WHERE session_id IN (${placeholders}) AND output_tokens_per_sec IS NOT NULL AND output_tokens_per_sec > 0
          GROUP BY session_id`
      ).all(...sessionIds);
      for (const s of speeds) {
        if (s.session_id && s.avg_tps > 0) {
          speedMap.set(s.session_id, Math.round(s.avg_tps * 10) / 10);
        }
      }
    } catch {
      // turn_metrics might be empty or missing table; skip gracefully
    }
  }

  const sessions = rows.map((r) => {
    let models = {};
    try { models = JSON.parse(r.models_json || '{}'); } catch { /* skip */ }

    const session = {
      session_id: r.session_id,
      provider: r.provider,
      project: r.project,
      started_at: r.started_at,
      ended_at: r.ended_at,
      turns: r.turns,
      models,
      output: r.output,
      tool_calls: Number(r.tool_calls) || 0,
      subagent_count: Number(r.subagent_count) || 0,
      files_edited: Number(r.files_edited) || 0,
      first_prompt: r.first_prompt || null,
      avg_speed_tps: speedMap.get(r.session_id) || null,
      advisor: null,
    };

    if (r.actual_model != null) {
      let reasons = [];
      try { reasons = JSON.parse(r.reasons_json || '[]'); } catch { /* skip */ }
      const weightedUsed = Number(r.weighted_used) || 0;
      const savingsWeighted = Math.max(0, weightedUsed - (Number(r.weighted_if_adequate) || 0));
      session.advisor = {
        adequate_tier: r.adequate_tier,
        actual_model: r.actual_model,
        recommended_model: r.recommended_model,
        confidence: r.confidence,
        reasons,
        weighted_used: weightedUsed,
        savings_weighted: savingsWeighted,
        // No advice: the recommendation is the model that ran, or Opus 5.5 for a
        // Claude session (effort and tool advice name something else).
        right_sized: r.recommended_model === r.actual_model || r.recommended_model === 'claude-opus-5-5',
      };
    }

    return session;
  });

  return { days, generatedAt: new Date().toISOString(), sessions };
}

/**
 * Strip the documentation "comment" key from a per-provider config map (modelLadders
 * / modelWeights) so the API echoes only real provider entries.
 * @param {any} src
 * @returns {Record<string, any>}
 */
function stripComment(src) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const key of Object.keys(src || {})) {
    if (key === 'comment') continue;
    out[key] = src[key];
  }
  return out;
}

/**
 * Build the /api/advisor response: this week + last week's report plus the config
 * ladder/weights the verdicts are derived from. topTimeFrames reuse the peak-hours
 * logic (buildPeakHours) rather than duplicating it.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @returns {object}
 */
function buildAdvisor(db, config) {
  // Top time frames for the current week, from the peak-hours engine (7 days).
  /** @type {Array<{label:string, shareOfWeek:number}>} */
  let topTimeFrames = [];
  try {
    const peakData = buildPeakHours(db, config, 7);
    for (const pData of Object.values(peakData.providers || {})) {
      if (pData && Array.isArray(pData.topFrames)) {
        topTimeFrames = topTimeFrames.concat(pData.topFrames);
      }
    }
    topTimeFrames.sort((a, b) => (b.weighted || 0) - (a.weighted || 0));
    topTimeFrames = topTimeFrames
      .slice(0, 5)
      .map((f) => ({ label: f.label, shareOfWeek: f.shareOfWeek }));
  } catch { /* non-fatal — report still renders without time frames */ }

  const { currentWeek, lastWeek } = getAdvisorSummary(db, config, { topTimeFrames });

  return {
    generatedAt: new Date().toISOString(),
    currentWeek,
    lastWeek,
    ladder: stripComment(config && config.modelLadders),
    weights: stripComment(config && config.modelWeights),
  };
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {object} deps
 * @param {object} deps.config
 * @param {import('node:sqlite').DatabaseSync} deps.db
 * @param {import('node:sqlite').DatabaseSync|null} [deps.performanceDb]
 * @param {() => object} deps.getStatus
 * @param {{onTestNotification?: () => Promise<object>|object}} deps.hooks
 */
function handleRequest(req, res, { config, db, performanceDb, getStatus, hooks }) {
  const lanePlannerDeps = {
    config,
    fence: config.lanePlanner && config.lanePlanner.fence,
    layoutsPath: config.lanePlanner && config.lanePlanner.layoutsPath,
    runTreeScript: config.lanePlanner && config.lanePlanner.runTreeScript,
    spawn: config.lanePlanner && config.lanePlanner.spawn,
    loadGenerator: config.lanePlanner && config.lanePlanner.loadGenerator,
  };
  if (handleLanePlannerRequest(req, res, lanePlannerDeps)) return;

  const url = new URL(req.url || '/', `http://127.0.0.1:${config.port}`);
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
    // Same Host allowlist and cross-site check as the Results and Lane Planner
    // routes (2026-11-03 review): without it a page that rebinds its own domain
    // to 127.0.0.1 could read /api/sessions, which carries first prompts. Extra
    // hosts (for example the phone widget's) go in config.lanePlanner.allowedHosts.
    // The Results routes run their own guard below, so they are skipped here.
    if (pathname !== '/api/results' && pathname !== '/api/results/prices') {
      const hosts = allowedHosts(config, req);
      const reason = req.method === 'GET' || req.method === 'HEAD'
        ? checkReadGuard(req, hosts)
        : checkMutationGuard(req, hosts);
      if (reason) return sendJson(res, 403, { error: reason });
    }

    if (pathname === '/api/status' && req.method === 'GET') {
      return sendJson(res, 200, getStatus());
    }

    if (pathname === '/api/history' && req.method === 'GET') {
      const daysParam = Number(url.searchParams.get('days'));
      const days = Number.isFinite(daysParam) && daysParam > 0 ? daysParam : 90;
      const provider = url.searchParams.get('provider') || undefined;
      try {
        const daily = historyDaily(db, { days, provider });
        const snapshots = historySnapshots(db, { days, provider });
        return sendJson(res, 200, { daily, snapshots });
      } catch (err) {
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      }
    }

    if (pathname === '/api/performance' && req.method === 'GET') {
      const daysParam = Number(url.searchParams.get('days'));
      const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.floor(daysParam) : 30;
      const provider = url.searchParams.get('provider') || undefined;
      try {
        return sendJson(res, 200, performanceSummary(performanceDb || db, { days, provider }));
      } catch (err) {
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      }
    }

    if (pathname === '/api/peak-hours' && req.method === 'GET') {
      const raw = Number(url.searchParams.get('days'));
      // default 90 when absent/invalid; clamp any provided value to >= 1.
      const days = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 90;
      try {
        return sendJson(res, 200, buildPeakHours(db, config, days));
      } catch (err) {
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      }
    }

    if (pathname === '/api/sessions' && req.method === 'GET') {
      const daysParam = Number(url.searchParams.get('days'));
      const limitParam = Number(url.searchParams.get('limit'));
      const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.floor(daysParam) : 30;
      // Contract: limit clamped to 1..200.
      const rawLimit = Number.isFinite(limitParam) && limitParam > 0 ? Math.floor(limitParam) : 50;
      const limit = Math.min(200, rawLimit);
      try {
        return sendJson(res, 200, buildSessions(db, days, limit));
      } catch (err) {
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      }
    }

    if (pathname === '/api/advisor' && req.method === 'GET') {
      try {
        return sendJson(res, 200, buildAdvisor(db, config));
      } catch (err) {
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      }
    }

    // Results tab: GET /api/results and PUT /api/results/prices.
    if (pathname === '/api/results' || pathname === '/api/results/prices') {
      if (handleResultsRequest(req, res, { config, db: performanceDb || db })) return;
    }

    if (pathname === '/api/test-notification' && req.method === 'POST') {
      if (!hooks || typeof hooks.onTestNotification !== 'function') {
        return sendJson(res, 501, { error: 'not built yet' });
      }
      Promise.resolve()
        .then(() => hooks.onTestNotification())
        .then((result) => sendJson(res, 200, result || { ok: true }))
        .catch((err) => sendJson(res, 500, { error: String((err && err.message) || err) }));
      return;
    }

    return sendJson(res, 404, { error: 'not found' });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }

  serveStatic(req, res, pathname);
}

/**
 * Starts the collector's HTTP server on 127.0.0.1:config.port.
 * @param {object} params
 * @param {object} params.config           parsed config.json
 * @param {import('node:sqlite').DatabaseSync} params.db
 * @param {import('node:sqlite').DatabaseSync|null} [params.performanceDb]
 * @param {() => object} params.getStatus  returns the last-built status.json object
 * @param {{onTestNotification?: () => Promise<object>|object}} [params.hooks]
 * @returns {Promise<import('node:http').Server>} resolves once listening; rejects on listen error (e.g. EADDRINUSE)
 */
export function startServer({ config, db, performanceDb = null, getStatus, hooks = {} }) {
  // One-time hourly_rollups backfill from the pre-existing usage_events history
  // (guarded by a meta key, so this is a no-op on every start after the first).
  // Runs before we accept connections so /api/peak-hours has data immediately.
  // Wrapped defensively: a backfill hiccup must never stop the server starting.
  try {
    backfillHourlyRollups(db, config);
  } catch {
    // best effort — ongoing rollups still keep hourly_rollups current
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        handleRequest(req, res, { config, db, performanceDb, getStatus, hooks });
      } catch (err) {
        try {
          sendJson(res, 500, { error: String((err && err.message) || err) });
        } catch {
          // response may already be partially sent; nothing more we can do
        }
      }
    });

    server.once('error', reject);
    server.listen(config.port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}
