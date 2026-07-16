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
import { historyDaily, historySnapshots } from './db.js';
import { backfillHourlyRollups } from './rollups.js';
import { buildPeakHours } from './peak-hours.js';
import { getLatestWeeklyReport, weeklyCalibration } from '../advisor/weekly-report.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_DIR = path.resolve(__dirname, '..', '..', 'dashboard');
// The dashboard consumes design/tokens.css + design/components/*/component.css
// directly, so the app and the design system can never drift. Served read-only
// with the same traversal guard + extension whitelist as the dashboard.
const DESIGN_DIR = path.resolve(__dirname, '..', '..', 'design');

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
    res.writeHead(200, { 'Content-Type': contentType });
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

/**
 * One /api/sessions row: the sessions columns the dashboard shows, camelCased,
 * with the advisor verdict nested under `advisor` (null until classified).
 * @param {Record<string, any>} r Joined sessions + advisor_sessions row.
 * @returns {object}
 */
function sessionRowToJson(r) {
  let models = {};
  try {
    models = JSON.parse(r.models_json || '{}') || {};
  } catch {
    models = {};
  }
  let advisor = null;
  if (r.adequate_tier) {
    let reasons = [];
    try {
      reasons = JSON.parse(r.reasons_json || '[]');
    } catch {
      reasons = [];
    }
    const weightedUsed = Number(r.weighted_used) || 0;
    const weightedIfAdequate = Number(r.weighted_if_adequate) || 0;
    advisor = {
      actualModel: r.actual_model,
      adequateTier: r.adequate_tier,
      recommendedModel: r.recommended_model,
      confidence: r.confidence,
      weightedUsed,
      weightedIfAdequate,
      savings: Math.max(0, weightedUsed - weightedIfAdequate),
      reasons,
      classifiedAt: r.classified_at,
    };
  }
  return {
    sessionId: r.session_id,
    provider: r.provider,
    project: r.project,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    turns: Number(r.turns) || 0,
    models,
    output: Number(r.output) || 0,
    toolCalls: Number(r.tool_calls) || 0,
    filesEdited: Number(r.files_edited) || 0,
    subagentCount: Number(r.subagent_count) || 0,
    firstPrompt: r.first_prompt == null ? null : r.first_prompt,
    advisor,
  };
}

/**
 * Rows for /api/sessions: recent sessions (by started_at) left-joined with
 * their advisor verdicts, newest first.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{days:number, provider?:string, limit:number}} opts
 * @returns {Array<object>}
 */
function buildSessions(db, { days, provider, limit }) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const where = provider ? 'AND s.provider = ?' : '';
  const params = provider ? [cutoff, provider, limit] : [cutoff, limit];
  const rows = db
    .prepare(
      `SELECT s.*, a.actual_model, a.adequate_tier, a.recommended_model, a.confidence,
              a.weighted_used, a.weighted_if_adequate, a.reasons_json, a.classified_at
         FROM sessions s
         LEFT JOIN advisor_sessions a ON a.session_id = s.session_id
        WHERE s.started_at >= ? ${where}
        ORDER BY s.started_at DESC
        LIMIT ?`
    )
    .all(...params);
  return rows.map(sessionRowToJson);
}

/** Local YYYY-MM-DD for `daysAgo` days before now (system-local, like db.js). */
function localDayAgo(daysAgo) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * The /api/advisor response: the latest stored weekly report plus a live
 * summary of the trailing `days` days — classified/over-provisioned counts,
 * total potential savings, per-provider calibration ("weighted tokens per 1%
 * of the weekly limit", approximate), and the top savings opportunities.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @param {number} days
 * @returns {object}
 */
function buildAdvisor(db, config, days) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const rows = db
    .prepare(
      `SELECT s.*, a.actual_model, a.adequate_tier, a.recommended_model, a.confidence,
              a.weighted_used, a.weighted_if_adequate, a.reasons_json, a.classified_at
         FROM sessions s
         JOIN advisor_sessions a ON a.session_id = s.session_id
        WHERE s.started_at >= ?
        ORDER BY s.started_at DESC`
    )
    .all(cutoff);

  const enabled = Object.keys((config && config.providers) || {}).filter(
    (p) => config.providers[p] && config.providers[p].enabled
  );
  const firstDay = localDayAgo(days - 1);
  const lastDay = localDayAgo(0);
  /** @type {Record<string, any>} */
  const calibration = {};
  for (const name of enabled) {
    calibration[name] = weeklyCalibration(db, name, firstDay, lastDay);
  }

  let totalSavings = 0;
  let overProvisionedCount = 0;
  const sessions = rows.map(sessionRowToJson);
  for (const s of sessions) {
    if (s.advisor && s.advisor.savings > 0) {
      overProvisionedCount++;
      totalSavings += s.advisor.savings;
    }
  }
  const topSessions = sessions
    .filter((s) => s.advisor && s.advisor.savings > 0)
    .sort((a, b) => b.advisor.savings - a.advisor.savings)
    .slice(0, 12);

  return {
    days,
    generatedAt: new Date().toISOString(),
    weekly: getLatestWeeklyReport(db),
    summary: {
      classifiedCount: sessions.length,
      overProvisionedCount,
      totalSavings,
      calibration,
    },
    topSessions,
  };
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {object} deps
 * @param {object} deps.config
 * @param {import('node:sqlite').DatabaseSync} deps.db
 * @param {() => object} deps.getStatus
 * @param {{onTestNotification?: () => Promise<object>|object}} deps.hooks
 */
function handleRequest(req, res, { config, db, getStatus, hooks }) {
  const url = new URL(req.url || '/', `http://127.0.0.1:${config.port}`);
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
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
      const rawDays = Number(url.searchParams.get('days'));
      const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.floor(rawDays) : 30;
      const rawLimit = Number(url.searchParams.get('limit'));
      const limit =
        Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 500) : 50;
      const provider = url.searchParams.get('provider') || undefined;
      try {
        return sendJson(res, 200, {
          days,
          limit,
          sessions: buildSessions(db, { days, provider, limit }),
        });
      } catch (err) {
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      }
    }

    if (pathname === '/api/advisor' && req.method === 'GET') {
      const rawDays = Number(url.searchParams.get('days'));
      const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.floor(rawDays) : 7;
      try {
        return sendJson(res, 200, buildAdvisor(db, config, days));
      } catch (err) {
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      }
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
 * @param {() => object} params.getStatus  returns the last-built status.json object
 * @param {{onTestNotification?: () => Promise<object>|object}} [params.hooks]
 * @returns {Promise<import('node:http').Server>} resolves once listening; rejects on listen error (e.g. EADDRINUSE)
 */
export function startServer({ config, db, getStatus, hooks = {} }) {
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
        handleRequest(req, res, { config, db, getStatus, hooks });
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
