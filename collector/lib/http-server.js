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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_DIR = path.resolve(__dirname, '..', '..', 'dashboard');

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
 * Serves a file from dashboard/, resolving "/" to index.html. Rejects any
 * path that would resolve outside DASHBOARD_DIR (no path traversal) and any
 * extension not in CONTENT_TYPES.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} pathname
 */
function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }

  const resolved = path.resolve(DASHBOARD_DIR, rel);
  const prefix = DASHBOARD_DIR + path.sep;
  if (resolved !== DASHBOARD_DIR && !resolved.startsWith(prefix)) {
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

    if (pathname === '/api/sessions' && req.method === 'GET') {
      return sendJson(res, 501, { error: 'not built yet' });
    }

    if (pathname === '/api/advisor' && req.method === 'GET') {
      return sendJson(res, 501, { error: 'not built yet' });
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
