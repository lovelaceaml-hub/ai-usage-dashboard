// @ts-check
/**
 * collector/lib/request-guard.js
 *
 * The one copy of the collector's request checks and JSON helpers, used by the
 * read routes (http-server.js), the Results routes (results/api.js) and the
 * Lane Planner routes (lane-planner-api.js).
 *
 * Read guard: the Host must be on the allowlist (defeats DNS rebinding, where a
 * hostile page points its own domain at 127.0.0.1) and Sec-Fetch-Site must not
 * be "cross-site".
 *
 * Mutation guard: JSON content type, the X-Lane-Planner: 1 header (a plain
 * cross-site form or fetch cannot send it, and no Access-Control-* header is
 * ever returned to allow it), an allowed Host, an Origin matching the Host, and
 * not cross-site.
 */

const DEFAULT_PORT = 8990;
// The phone path: Tailscale forwards the original Host header unchanged, so a
// request arriving that way carries this name instead of a loopback one.
const DEFAULT_TAILSCALE_HOST = 'anthonys-macbook-pro.tailb0b3c2.ts.net';

/**
 * The Host-header allowlist. Built fresh from `config`, so a config-driven port
 * or extra host takes effect without a code change. Passing `req` also allows
 * the port the request actually arrived on (equal to config.port on the live
 * collector).
 *
 * Optional config: `tailscaleHost` replaces the default name, and
 * `lanePlanner.allowedHosts` adds hosts (for example a phone widget's).
 *
 * @param {any} config
 * @param {import('node:http').IncomingMessage} [req]
 * @returns {Set<string>} lowercased allowed Host header values
 */
export function allowedHosts(config, req) {
  const ports = new Set([(config && config.port) || DEFAULT_PORT]);
  const local = req && req.socket && req.socket.localPort;
  if (local) ports.add(local);
  const tailscaleHost = (config && config.tailscaleHost) || DEFAULT_TAILSCALE_HOST;
  const hosts = [tailscaleHost];
  for (const port of ports) {
    hosts.push(`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `${tailscaleHost}:${port}`);
  }
  const extra = config && config.lanePlanner && config.lanePlanner.allowedHosts;
  if (Array.isArray(extra)) for (const h of extra) if (typeof h === 'string' && h) hosts.push(h);
  return new Set(hosts.map((h) => h.toLowerCase()));
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {Set<string>} hosts
 * @returns {string|null} a rejection reason, or null when the request passes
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
 * @returns {string|null} a rejection reason, or null when the request passes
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
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {object} obj
 */
export function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Reads a request body up to `maxBytes`, then JSON-parses it. Rejects with
 * `err.code === 'BODY_TOO_LARGE'` or `'INVALID_JSON'`. An empty body resolves
 * to `{}`.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<any>}
 */
export function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        // Do not destroy the socket here: the client may still be mid-send,
        // and tearing down the connection now surfaces as a connection reset
        // on their side instead of the 413 response. Stop buffering (so an
        // oversized body cannot grow memory past maxBytes) but keep draining
        // until the client finishes, then reject.
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (tooLarge) {
        reject(Object.assign(new Error('request body too large'), { code: 'BODY_TOO_LARGE' }));
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { code: 'INVALID_JSON' }));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}
