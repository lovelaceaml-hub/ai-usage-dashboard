// @ts-check
/**
 * collector/results/api.js
 *
 * GET /api/results and PUT /api/results/prices. Guarded the same way as the
 * Lane Planner routes in collector/lib/lane-planner-api.js: the GET passes the
 * read guard (allowed Host, not cross-site); the PUT passes the mutation guard
 * (JSON content type, X-Lane-Planner: 1, allowed Host, Origin matching Host,
 * not cross-site). The guard logic is copied, not imported, because that
 * module does not export it and belongs to another lane.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeResults } from './compute.js';
import { readPrices, validatePrices, writePrices } from './prices.js';
import { ALLOWED_DAYS, CACHE_TTL_MS, DEFAULT_DAYS, LEDGER_PATH } from './defaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const TAILSCALE_HOST = 'anthonys-macbook-pro.tailb0b3c2.ts.net';
const DEFAULT_PORT = 8990;
const MAX_BODY_BYTES = 16 * 1024;

/** @type {Map<string, any>} */
const cache = new Map();

/** Clears the in-memory results cache (after a price change, and in tests). */
export function clearResultsCache() {
  cache.clear();
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {object} obj
 */
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

/**
 * The collector's data directory (config.dataDir, relative to the repo root).
 * @param {any} config
 * @returns {string}
 */
export function resolveDataDir(config) {
  const dir = (config && config.dataDir) || 'data';
  return path.isAbsolute(dir) ? dir : path.join(PROJECT_ROOT, dir);
}

/**
 * Same allowlist as lane-planner-api.js buildAllowedHosts, plus the port the
 * request actually arrived on (equal to config.port on the live collector).
 * @param {any} config
 * @param {import('node:http').IncomingMessage} req
 * @returns {Set<string>}
 */
export function allowedHosts(config, req) {
  const ports = new Set([(config && config.port) || DEFAULT_PORT]);
  const local = req.socket && req.socket.localPort;
  if (local) ports.add(local);
  const hosts = [TAILSCALE_HOST];
  for (const port of ports) {
    hosts.push(`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `${TAILSCALE_HOST}:${port}`);
  }
  const extra = config && config.lanePlanner && config.lanePlanner.allowedHosts;
  if (Array.isArray(extra)) for (const h of extra) if (typeof h === 'string' && h) hosts.push(h);
  return new Set(hosts.map((h) => h.toLowerCase()));
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {Set<string>} hosts
 * @returns {string|null}
 */
export function checkReadGuard(req, hosts) {
  const host = req.headers.host;
  if (!host || !hosts.has(String(host).toLowerCase())) return 'host not allowed';
  if (req.headers['sec-fetch-site'] === 'cross-site') return 'cross-site request blocked';
  return null;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {Set<string>} hosts
 * @returns {string|null}
 */
export function checkMutationGuard(req, hosts) {
  const mediaType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return 'content-type must be application/json';
  if (req.headers['x-lane-planner'] !== '1') return 'missing X-Lane-Planner header';
  const host = req.headers.host;
  if (!host || !hosts.has(String(host).toLowerCase())) return 'host not allowed';
  const origin = req.headers.origin;
  if (origin) {
    let originHost;
    try {
      originHost = new URL(String(origin)).host;
    } catch {
      return 'invalid origin header';
    }
    if (originHost !== host) return 'origin does not match host';
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') return 'cross-site request blocked';
  return null;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<any>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('request body too large'), { code: 'BODY_TOO_LARGE' }));
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { code: 'INVALID_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Reads the ledger text, or null when it is missing or unreadable.
 * @param {string} ledgerPath
 * @returns {string|null}
 */
function readLedger(ledgerPath) {
  try {
    return fs.readFileSync(ledgerPath, 'utf8');
  } catch {
    return null;
  }
}

/** Most cache entries kept at once (results plus shared per-days work). */
const CACHE_MAX_ENTRIES = 50;

/**
 * Drops expired entries, then the oldest ones beyond CACHE_MAX_ENTRIES.
 * @param {number} now
 */
function pruneCache(now) {
  for (const [key, entry] of cache) if (now - entry.at >= CACHE_TTL_MS) cache.delete(key);
  while (cache.size > CACHE_MAX_ENTRIES) cache.delete(/** @type {string} */ (cache.keys().next().value));
}

/** Current number of cache entries (tests). */
export function resultsCacheSize() {
  return cache.size;
}

/**
 * Builds (or returns the cached) results for one query. The heavy,
 * project-independent work (chats, weekly budgets, helper costs) is cached
 * once per days value; the response is cached per days and project. An error
 * response (an unknown project) is never cached. Exposed for tests.
 * @param {object} deps
 * @param {any} deps.config
 * @param {import('node:sqlite').DatabaseSync|null} deps.db
 * @param {number} days
 * @param {string} project
 * @returns {{status: number, body: any, cached: boolean}}
 */
export function getResults({ config, db }, days, project) {
  const now = Date.now();
  pruneCache(now);
  const key = `result|${days}|${project}`;
  const hit = cache.get(key);
  if (hit) return { status: hit.status, body: hit.body, cached: true };
  const sharedKey = `shared|${days}`;
  const sharedHit = cache.get(sharedKey);
  const opts = (config && config.results) || {};
  const started = performance.now();
  const result = computeResults({
    ledgerText: readLedger(opts.ledgerPath || LEDGER_PATH),
    prices: readPrices(resolveDataDir(config)),
    db,
    config,
    days,
    project,
    // Reusing the shared work also reuses its clock, so one response never
    // mixes two windows.
    nowMs: sharedHit ? sharedHit.nowMs : now,
    shared: (run) => {
      if (sharedHit) return sharedHit.value;
      const value = run();
      cache.set(sharedKey, { at: now, nowMs: now, value });
      return value;
    },
  });
  if (result.status === 200) cache.set(key, { at: sharedHit ? sharedHit.at : now, status: result.status, body: result.body });
  pruneCache(now);
  if (!sharedHit && result.status === 200) {
    // Same line format as the collector's log(); how long a fresh window held the thread.
    const ms = Math.round(performance.now() - started);
    process.stderr.write(`${new Date().toISOString()} [info] results: computed ${days} days in ${ms} ms\n`);
  }
  return { status: result.status, body: result.body, cached: false };
}

/**
 * Routes the two Results requests. Returns true when it handled the request.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{config: any, db: import('node:sqlite').DatabaseSync|null}} deps
 * @returns {boolean}
 */
export function handleResultsRequest(req, res, deps) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const method = req.method || 'GET';
  const hosts = allowedHosts(deps.config, req);

  if (url.pathname === '/api/results') {
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'method not allowed' });
      return true;
    }
    const reason = checkReadGuard(req, hosts);
    if (reason) {
      sendJson(res, 403, { error: reason });
      return true;
    }
    const rawDays = Number(url.searchParams.get('days'));
    const days = ALLOWED_DAYS.includes(rawDays) ? rawDays : DEFAULT_DAYS;
    const project = url.searchParams.get('project') || 'all';
    try {
      const { status, body } = getResults(deps, days, project);
      sendJson(res, status, body);
    } catch (err) {
      sendJson(res, 500, { error: String((err && /** @type {any} */ (err).message) || err) });
    }
    return true;
  }

  if (url.pathname === '/api/results/prices') {
    if (method !== 'PUT') {
      sendJson(res, 405, { error: 'method not allowed' });
      return true;
    }
    const reason = checkMutationGuard(req, hosts);
    if (reason) {
      sendJson(res, 403, { error: reason });
      return true;
    }
    readJsonBody(req)
      .then((body) => {
        const v = validatePrices(body);
        if (!v.ok) return sendJson(res, 400, { error: v.error });
        const dataDir = resolveDataDir(deps.config);
        writePrices(dataDir, v.prices);
        clearResultsCache();
        return sendJson(res, 200, readPrices(dataDir));
      })
      .catch((err) => {
        if (err && err.code === 'BODY_TOO_LARGE') return sendJson(res, 413, { error: 'request body too large' });
        if (err && err.code === 'INVALID_JSON') return sendJson(res, 400, { error: 'invalid JSON body' });
        return sendJson(res, 500, { error: String((err && err.message) || err) });
      });
    return true;
  }

  return false;
}
