// @ts-check
/**
 * Server API for the Lane Planner page, plus its fenced Write endpoint.
 *
 * Everything here is reachable over the collector's existing loopback HTTP
 * server, which is itself reachable from Anthony's phone over Tailscale. The
 * Write endpoint can create or overwrite files on disk, so every route in
 * this file treats the path fence, the deny list, the overwrite guard, the
 * cross-site request guard, and the argv-only spawn as load-bearing security
 * controls, not conveniences.
 *
 * `handleLanePlannerRequest(req, res, deps)` is the single entry point,
 * wired into collector/lib/http-server.js with one import line, a small deps
 * object built from `config.lanePlanner` (undefined in production, which
 * makes every field fall back to its real default below), and one early
 * call at the top of `handleRequest`. It returns true when it handled the
 * request so the caller returns immediately, and false when the request is
 * not one of ours.
 *
 * `deps` shape: { config, loadGenerator, layoutsPath, fence, runTreeScript, spawn }.
 * All fields except `config` are optional and default to the real values
 * below; tests override them with temp-dir fence roots, a temp layouts file,
 * a fake spawn, and a fake loadGenerator.
 *
 * `loadGenerator` is an async function resolving Lane 1's
 * dashboard/lane-planner/generator.js. The default implementation does the
 * dynamic import lazily, the first time a preview or write request needs it,
 * never a static import, because that file does not exist in this lane's
 * worktree; it resolves to null when the module is missing. Null yields 503
 * with `{ error: 'generator module missing' }`. Lane 5 verifies the real
 * module after merge.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn as realSpawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_DIR = path.resolve(__dirname, '..', '..', 'dashboard');

const MAX_BODY_BYTES = 512 * 1024;
const SCRIPT_TIMEOUT_MS = 60000;
const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;
const LAYOUT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Every lane id used to name a work order or a lane-record file: exactly
// "L" followed by one or more digits, so it can never contain a path
// separator, a ".." segment, or any other character a filesystem cares
// about. Enforced on every lane in layout.lanes for both preview and
// write, so a malicious id is rejected before any path is ever built
// from it, not merely caught by the fence check below.
const LANE_ID_RE = /^L[0-9]+$/;
const GENERATOR_SPECIFIER = '../../dashboard/lane-planner/generator.js';

const DEFAULT_DENY = ['OptimuMedicine', 'NEW OPTIMUMEDICINE', 'Finances', 'Family budget'];
const DEFAULT_FENCE = {
  roots: ['/Users/anthony/Projects/docs', '/Users/anthony/Projects/*/docs'],
  deny: DEFAULT_DENY,
};
const DEFAULT_RUN_TREE_SCRIPT = '/Users/anthony/.claude/scripts/new-run-tree.sh';
const DEFAULT_LAYOUTS_PATH = path.resolve(__dirname, '..', '..', 'data', 'lane-layouts.json');
const DEFAULT_LANE_PLANNER_PORT = 8990;
// The phone path: Anthony's reverse proxy forwards the original Host header
// unchanged, so a request arriving over Tailscale carries this Host rather
// than a loopback one.
const TAILSCALE_HOST = 'anthonys-macbook-pro.tailb0b3c2.ts.net';

/**
 * The Host-header allowlist for the mutation guard (defeats DNS rebinding,
 * where an attacker-controlled page can make the browser send a same-Origin
 * request whose Host header resolves to this server despite not actually
 * being 127.0.0.1/localhost). Built fresh per request from `config` so a
 * config-driven port or extra allowed host takes effect without a restart.
 * @param {any} config
 * @returns {Set<string>} lowercased allowed Host header values
 */
function buildAllowedHosts(config) {
  const port = (config && config.port) || DEFAULT_LANE_PLANNER_PORT;
  const hosts = [
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
    TAILSCALE_HOST,
    `${TAILSCALE_HOST}:${port}`,
  ];
  const extra = config && config.lanePlanner && config.lanePlanner.allowedHosts;
  if (Array.isArray(extra)) {
    for (const h of extra) {
      if (typeof h === 'string' && h) hosts.push(h);
    }
  }
  return new Set(hosts.map((h) => h.toLowerCase()));
}

/** @type {any} Cached successful dynamic import of Lane 1's generator module. */
let cachedGenerator = null;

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
 * Default `loadGenerator`: dynamic import only, cached only on success so a
 * missing module is retried on every call (cheap, and lets the route start
 * working the moment the module lands after merge, with no process
 * restart).
 * @returns {Promise<any|null>}
 */
async function defaultLoadGenerator() {
  if (cachedGenerator) return cachedGenerator;
  try {
    cachedGenerator = await import(GENERATOR_SPECIFIER);
    return cachedGenerator;
  } catch {
    return null;
  }
}

/**
 * Merges a caller-supplied fence with the real defaults field by field, so
 * overriding one field never silently drops the other: setting only `deny`
 * in config.json must not blank out the default roots (which would brick
 * the feature), and setting only `roots` must not drop the confidential
 * DEFAULT_DENY entries. `roots` falls back to DEFAULT_FENCE.roots when not
 * given or given as an empty array; `deny` is always the union of
 * DEFAULT_DENY and whatever the caller supplied, never a replacement.
 * @param {any} rawFence
 * @returns {{ roots: string[], deny: string[] }}
 */
function resolveFence(rawFence) {
  const provided = rawFence || {};
  const roots = Array.isArray(provided.roots) && provided.roots.length > 0
    ? provided.roots
    : DEFAULT_FENCE.roots;
  const providedDeny = Array.isArray(provided.deny) ? provided.deny : [];
  const deny = [...new Set([...DEFAULT_DENY, ...providedDeny])];
  return { roots, deny };
}

/**
 * Fills in defaults for every dep the caller did not supply. Production
 * wiring (http-server.js) passes `config.lanePlanner`'s fields, which are
 * all undefined absent a `lanePlanner` key in config.json, so every field
 * below falls back to its real value on the running collector.
 * @param {any} rawDeps
 */
function resolveDeps(rawDeps) {
  const d = rawDeps || {};
  return {
    config: d.config,
    loadGenerator: typeof d.loadGenerator === 'function' ? d.loadGenerator : defaultLoadGenerator,
    layoutsPath: d.layoutsPath || DEFAULT_LAYOUTS_PATH,
    fence: resolveFence(d.fence),
    runTreeScript: d.runTreeScript || DEFAULT_RUN_TREE_SCRIPT,
    spawn: typeof d.spawn === 'function' ? d.spawn : realSpawn,
    allowedHosts: buildAllowedHosts(d.config),
  };
}

/**
 * Reads a request body up to `maxBytes`, then JSON-parses it. Rejects with
 * `err.code === 'BODY_TOO_LARGE'` or `'INVALID_JSON'` on failure. An empty
 * body resolves to `{}`.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<any>}
 */
function readJsonBody(req, maxBytes) {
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
        // and tearing down the connection now surfaces as a connection
        // reset on their side instead of the 413 response. Stop buffering
        // (so an oversized body cannot grow memory past maxBytes) but keep
        // draining until the client finishes, then reject.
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

/**
 * Sends the appropriate error response for a readJsonBody rejection: 413 for
 * an oversized body, 400 for anything else (a JSON parse error).
 * @param {import('node:http').ServerResponse} res
 * @param {any} err
 */
function sendBodyError(res, err) {
  if (err && err.code === 'BODY_TOO_LARGE') {
    sendJson(res, 413, { error: 'request body too large' });
    return;
  }
  sendJson(res, 400, { error: 'invalid JSON body' });
}

/**
 * The cross-site request guard applied to every mutating route (POST, PUT,
 * DELETE): Content-Type must be exactly application/json (a media-type
 * prefix match; a charset parameter is fine), the custom header
 * X-Lane-Planner: 1 must be present (this alone defeats a plain cross-origin
 * form or fetch, since it is not on the CORS-safelisted header list and no
 * Access-Control-* header is ever sent back to allow it), the Host header
 * must be in `deps.allowedHosts` (defeats DNS rebinding: an Origin-equals-
 * Host check alone is worthless if the attacker also controls what Host the
 * browser sends), a present Origin header's host must equal the Host header,
 * and Sec-Fetch-Site must not be "cross-site".
 * @param {import('node:http').IncomingMessage} req
 * @param {ReturnType<typeof resolveDeps>} deps
 * @returns {string|null} a rejection reason, or null when the request passes
 */
function checkMutationGuard(req, deps) {
  const contentType = String(req.headers['content-type'] || '');
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return 'content-type must be application/json';

  if (req.headers['x-lane-planner'] !== '1') return 'missing X-Lane-Planner header';

  const host = req.headers['host'];
  if (!host || !deps.allowedHosts.has(String(host).toLowerCase())) return 'host not allowed';

  const origin = req.headers['origin'];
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
 * Runs the mutation guard and, on failure, sends 403 JSON itself.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof resolveDeps>} deps
 * @returns {boolean} true when the request may proceed
 */
function enforceMutationGuard(req, res, deps) {
  const reason = checkMutationGuard(req, deps);
  if (reason) {
    sendJson(res, 403, { error: reason });
    return false;
  }
  return true;
}

/**
 * The read guard applied to every lane-planner GET data route (targets,
 * plans, plan, layouts, layouts/:name) but never to the /lane-planner page
 * itself: Host must be in `deps.allowedHosts` (defeats DNS rebinding, same
 * reasoning as the mutation guard above) and Sec-Fetch-Site must not be
 * "cross-site" (defeats a plain cross-site GET, which carries no preflight
 * and so is not stopped by the custom-header trick the mutation guard
 * relies on). A GET carries no JSON body and no custom header, so unlike
 * the mutation guard this does not check Content-Type or X-Lane-Planner.
 * @param {import('node:http').IncomingMessage} req
 * @param {ReturnType<typeof resolveDeps>} deps
 * @returns {string|null} a rejection reason, or null when the request passes
 */
function checkReadGuard(req, deps) {
  const host = req.headers['host'];
  if (!host || !deps.allowedHosts.has(String(host).toLowerCase())) return 'host not allowed';
  if (req.headers['sec-fetch-site'] === 'cross-site') return 'cross-site request blocked';
  return null;
}

/**
 * Runs the read guard and, on failure, sends 403 JSON itself.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof resolveDeps>} deps
 * @returns {boolean} true when the request may proceed
 */
function enforceReadGuard(req, res, deps) {
  const reason = checkReadGuard(req, deps);
  if (reason) {
    sendJson(res, 403, { error: reason });
    return false;
  }
  return true;
}

/**
 * @param {string} content
 * @returns {string}
 */
function sha256(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * @param {string} p
 * @returns {boolean}
 */
function isExistingDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {string} p
 * @returns {string}
 */
function safeRealpath(p) {
  try {
    // realpathSync.native (the native realpath(3) call) is required here,
    // not the pure-JS fs.realpathSync: on a case-insensitive filesystem
    // (APFS's default), the native call canonicalizes a path to its actual
    // on-disk casing, while the JS implementation leaves case untouched.
    // Without this, "/Users/anthony/Projects/optimumedicine/docs" would
    // never come back as "OptimuMedicine" and a case-mismatched deny entry
    // would silently fail to match.
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

/**
 * Normalizes a string for deny-list comparison: Unicode NFC normalization
 * then lowercasing, so a differently-cased or differently-composed path
 * segment still matches a configured deny entry. Used as a second,
 * independent layer on top of realpath's own case canonicalization (see
 * safeRealpath), since the two are cross-checks for each other rather than
 * a single point of failure.
 * @param {string} s
 * @returns {string}
 */
function denyKey(s) {
  return String(s).normalize('NFC').toLowerCase();
}

/**
 * @param {string[]|undefined} deny
 * @returns {Set<string>}
 */
function buildDenySet(deny) {
  return new Set((deny || []).map(denyKey));
}

/**
 * Canonicalizes one fence root into a parts array for segment-by-segment
 * comparison. A root with no `*` must already exist and is fully
 * realpath-resolved. A root with a `*` segment (exactly one path segment,
 * matched positionally, never a glob library or a whole-string regex)
 * realpath-resolves only its base (the part before the `*`, which must
 * exist); the `*` and any suffix segments stay literal, since the segment
 * the `*` stands for is only known per-candidate. Resolving the base is
 * what keeps this correct on macOS, where a temp directory's realpath sits
 * under /private and a non-resolved root would never match.
 * @param {string} root
 * @returns {string[]}
 */
function canonicalizeRootParts(root) {
  const parts = path.resolve(root).split(path.sep);
  const starIndex = parts.indexOf('*');
  if (starIndex === -1) {
    return safeRealpath(root).split(path.sep);
  }
  const baseDir = parts.slice(0, starIndex).join(path.sep) || path.sep;
  const realBase = safeRealpath(baseDir);
  const suffixParts = parts.slice(starIndex + 1);
  return [...realBase.split(path.sep), '*', ...suffixParts];
}

/**
 * Checks a realpath-resolved candidate's parts against one canonicalized
 * fence root's parts. The candidate may have more trailing segments than
 * the root (the file lives inside the fenced directory). A `*` root segment
 * matches exactly one candidate segment that is non-empty, not `.` or `..`,
 * and not in `denySet`.
 * @param {string[]} candidateParts
 * @param {string[]} rootParts
 * @param {Set<string>} denySet
 * @returns {boolean}
 */
function matchesFenceRoot(candidateParts, rootParts, denySet) {
  if (candidateParts.length < rootParts.length) return false;
  for (let i = 0; i < rootParts.length; i++) {
    const rp = rootParts[i];
    const cp = candidateParts[i];
    if (rp === '*') {
      if (!cp || cp === '.' || cp === '..') return false;
      if (denySet.has(denyKey(cp))) return false;
      continue;
    }
    if (cp !== rp) return false;
  }
  return true;
}

/**
 * The fence rule: after realpath resolution of both the path and every
 * configured root, the result must sit under one of `fence.roots` and its
 * `*`-matched top-level folder (when the matching root has one) must not be
 * in `fence.deny`. A `..` segment in the raw input is rejected outright
 * (not merely normalized away), and a symlink anywhere on the existing
 * portion of the path is resolved to its real target before the fence
 * check runs, so a symlink inside the fence that points outside it is
 * caught. Works whether or not the target itself already exists (a brand
 * new plan file's parent directory is walked instead); the segments
 * between the deepest existing ancestor and the target may not contain
 * `..` or be empty.
 * @param {any} rawPath
 * @param {{ roots?: string[], deny?: string[] }} fence
 * @returns {{ ok: true, resolved: string } | { ok: false }}
 */
function resolveFenced(rawPath, fence) {
  const roots = (fence && fence.roots) || [];
  const deny = buildDenySet(fence && fence.deny);

  if (typeof rawPath !== 'string' || rawPath.length === 0) return { ok: false };
  if (!path.isAbsolute(rawPath)) return { ok: false };
  if (rawPath.split(path.sep).includes('..')) return { ok: false };

  const normalized = path.resolve(rawPath);
  let ancestor = normalized;
  const remainder = [];
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return { ok: false };
    remainder.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  if (remainder.some((seg) => seg === '' || seg === '.' || seg === '..')) return { ok: false };

  let realAncestor;
  try {
    // native realpath, same reasoning as safeRealpath above: it canonicalizes
    // case on a case-insensitive filesystem, where the JS implementation
    // would not.
    realAncestor = fs.realpathSync.native(ancestor);
  } catch {
    return { ok: false };
  }
  const real = remainder.length > 0 ? path.join(realAncestor, ...remainder) : realAncestor;
  const realParts = real.split(path.sep);

  const matched = roots.some((root) => matchesFenceRoot(realParts, canonicalizeRootParts(root), deny));
  if (!matched) return { ok: false };
  return { ok: true, resolved: real };
}

/**
 * Lists every existing directory the fence's roots describe, expanding a
 * single `*` segment (exactly one folder name) by scanning its parent
 * directory and skipping any folder named in `fence.deny`. Non-existent
 * candidates are silently skipped, not errors. Every returned path is
 * realpath resolved.
 * @param {{ roots?: string[], deny?: string[] }} fence
 * @returns {string[]}
 */
function enumerateFenceRoots(fence) {
  const roots = (fence && fence.roots) || [];
  const deny = buildDenySet(fence && fence.deny);
  const results = [];
  for (const root of roots) {
    const parts = path.resolve(root).split(path.sep);
    const starIndex = parts.indexOf('*');
    if (starIndex === -1) {
      if (isExistingDir(root)) results.push(safeRealpath(root));
      continue;
    }
    const baseDir = parts.slice(0, starIndex).join(path.sep) || path.sep;
    const suffixParts = parts.slice(starIndex + 1);
    let entries;
    try {
      entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (deny.has(denyKey(entry.name))) continue;
      const candidate = path.join(baseDir, entry.name, ...suffixParts);
      if (isExistingDir(candidate)) results.push(safeRealpath(candidate));
    }
  }
  return [...new Set(results)].sort();
}

/**
 * Writes `content` to `targetPath` via a temp file in the same directory,
 * then renames it into place, so a failed write never leaves a partial
 * target file and never leaves a temp file behind. Creates the target
 * directory if needed (used for the layouts store's first save, and for a
 * brand new run tree's lanes directory).
 * @param {string} targetPath
 * @param {string} content
 */
function writeFileAtomic(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.lane-planner-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`
  );
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // temp file was never created, or is already gone; nothing to clean up
    }
    throw err;
  }
}

/**
 * Defense in depth for a target file built by joining a directory with a
 * caller- or generator-supplied name segment (a lane id, a seed file name):
 * true only when the resolved target still sits inside the resolved
 * directory. `path.join` silently collapses a ".." segment (e.g.
 * `path.join('/a/b', '../c')` is `/a/c`, not an error), so this check is
 * what actually catches an escape that already made it past the caller's
 * own validation (or a future caller that has none). Not a replacement for
 * validating the name up front, since a name with no ".." but an
 * unexpected shape (e.g. containing its own path separator) is still worth
 * rejecting before it is used at all; this is the last-line check right
 * before the write.
 * @param {string} targetFile
 * @param {string} dir
 * @returns {boolean}
 */
function isInsideDir(targetFile, dir) {
  return path.resolve(targetFile).startsWith(path.resolve(dir) + path.sep);
}

/**
 * A minimal line-based unified diff (LCS based). Falls back to a coarse
 * whole-file replace hunk when the line-count product is too large for the
 * O(n*m) table, since this diff is for a human preview, not a correctness
 * guarantee.
 * @param {string} oldText
 * @param {string} newText
 * @param {string} label
 * @returns {string}
 */
function computeUnifiedDiff(oldText, newText, label) {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const n = oldLines.length;
  const m = newLines.length;

  if (n * m > 4_000_000) {
    return [
      `--- a/${label}`,
      `+++ b/${label}`,
      `@@ -1,${n} +1,${m} @@`,
      ...oldLines.map((l) => `-${l}`),
      ...newLines.map((l) => `+${l}`),
    ].join('\n');
  }

  const dp = new Array(n + 1);
  for (let i = 0; i <= n; i++) dp[i] = new Uint32Array(m + 1);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = oldLines[i] === newLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: 'ctx', oldLine: i + 1, newLine: j + 1, text: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'del', oldLine: i + 1, text: oldLines[i] });
      i++;
    } else {
      ops.push({ type: 'add', newLine: j + 1, text: newLines[j] });
      j++;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', oldLine: i + 1, text: oldLines[i] });
    i++;
  }
  while (j < m) {
    ops.push({ type: 'add', newLine: j + 1, text: newLines[j] });
    j++;
  }

  const CONTEXT = 3;
  const hunks = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx].type === 'ctx') {
      idx++;
      continue;
    }
    let start = idx;
    let back = 0;
    while (start > 0 && ops[start - 1].type === 'ctx' && back < CONTEXT) {
      start--;
      back++;
    }
    let end = idx;
    while (end < ops.length) {
      if (ops[end].type !== 'ctx') {
        end++;
        continue;
      }
      let k = end;
      while (k < ops.length && ops[k].type === 'ctx') k++;
      const run = k - end;
      if (run > CONTEXT * 2 || k === ops.length) {
        end = Math.min(ops.length, end + CONTEXT);
        break;
      }
      end = k;
    }
    hunks.push(ops.slice(start, end));
    idx = end;
  }

  if (hunks.length === 0) {
    return `--- a/${label}\n+++ b/${label}\n`;
  }

  const out = [`--- a/${label}`, `+++ b/${label}`];
  for (const hunk of hunks) {
    const firstOld = hunk.find((o) => o.type !== 'add');
    const firstNew = hunk.find((o) => o.type !== 'del');
    const oldStart = firstOld ? firstOld.oldLine : 1;
    const newStart = firstNew ? firstNew.newLine : 1;
    const oldCount = hunk.filter((o) => o.type !== 'add').length;
    const newCount = hunk.filter((o) => o.type !== 'del').length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of hunk) {
      if (op.type === 'ctx') out.push(` ${op.text}`);
      else if (op.type === 'del') out.push(`-${op.text}`);
      else out.push(`+${op.text}`);
    }
  }
  return out.join('\n');
}

/**
 * @param {any} layout
 * @returns {string|null} an error message, or null when the layout is valid
 * enough to act on
 */
function validateLayout(layout) {
  if (!layout || typeof layout !== 'object') return 'missing layout';
  if (layout.mode !== 'new' && layout.mode !== 'update') return 'layout.mode must be "new" or "update"';
  if (typeof layout.targetDocsDir !== 'string' || layout.targetDocsDir.length === 0) {
    return 'layout.targetDocsDir is required';
  }
  if (typeof layout.planId !== 'string' || !PLAN_ID_RE.test(layout.planId)) {
    return 'layout.planId is missing or invalid';
  }
  if (layout.mode === 'new' && (typeof layout.title !== 'string' || layout.title.length === 0)) {
    return 'layout.title is required for a new plan';
  }
  if (layout.mode === 'update' && (typeof layout.existingPlanPath !== 'string' || layout.existingPlanPath.length === 0)) {
    return 'layout.existingPlanPath is required in update mode';
  }
  if (Array.isArray(layout.lanes)) {
    for (const lane of layout.lanes) {
      const id = lane && typeof lane === 'object' ? lane.id : lane;
      if (typeof id !== 'string' || !LANE_ID_RE.test(id)) {
        return 'lane ids must match ^L[0-9]+$';
      }
    }
  }
  return null;
}

/**
 * The run tree path for a layout: `<targetDocsDir>/runs/<planId>`, built by
 * plain string concatenation (matching Lane 1's own `derivePaths`) rather
 * than `path.join`/realpath, so the value this module writes to, spawns
 * with, and returns is byte-identical to the one embedded inside the
 * generator's own output (its Kickoff section quotes this same path).
 * @param {any} layout
 * @returns {string}
 */
function deriveRunTreePath(layout) {
  return `${layout.targetDocsDir}/runs/${layout.planId}`;
}

/**
 * Resolves the target plan path for a layout. New mode is
 * `<targetDocsDir>/PLAN-<planId>.md`, matching Lane 1's generator exactly
 * (plain string concatenation of the already-fenced docs dir and the
 * already-validated plan id, so it cannot itself escape the fence); update
 * mode fences `existingPlanPath` directly and uses it as given.
 * @param {any} layout
 * @param {{ roots?: string[], deny?: string[] }} fence
 * @returns {{ ok: true, targetPath: string } | { ok: false, error: string }}
 */
function resolveTargetPath(layout, fence) {
  if (layout.mode === 'update') {
    const check = resolveFenced(layout.existingPlanPath, fence);
    if (!check.ok) return { ok: false, error: 'existing plan path is outside the allowed fence' };
    return { ok: true, targetPath: layout.existingPlanPath };
  }
  return { ok: true, targetPath: `${layout.targetDocsDir}/PLAN-${layout.planId}.md` };
}

/**
 * Builds the preview payload shared by GET-time preview and the fresh
 * preview returned on a 409.
 * @param {any} layout
 * @param {any} generator
 * @param {string} targetPath
 * @param {boolean} exists
 * @param {string|null} currentSha
 * @param {string|null} existingText
 * @param {string} runTreeScript
 */
function buildPreviewPayload(layout, generator, targetPath, exists, currentSha, existingText, runTreeScript) {
  let text;
  let diff = null;
  let report = null;
  if (layout.mode === 'update') {
    const patched = generator.renderLanesPatch(existingText || '', layout);
    text = patched.text;
    report = patched.report != null ? patched.report : null;
    diff = computeUnifiedDiff(existingText || '', text, path.basename(targetPath));
  } else {
    text = generator.renderNewPlan(layout);
    // New mode over an already-existing target: still show what would
    // change (the write route's overwrite guard can send this same payload
    // back on a 409), but there is no lane-by-lane report to produce here,
    // only a whole-file diff.
    if (exists) {
      diff = computeUnifiedDiff(existingText || '', text, path.basename(targetPath));
    }
  }
  const runTreePath = deriveRunTreePath(layout);
  const runTreeCommand = `bash ${runTreeScript} ${layout.targetDocsDir} ${layout.planId} ${targetPath}`;
  return { targetPath, exists, sha256: currentSha, text, diff, report, runTreeCommand, runTreePath };
}

/**
 * Runs the record tree script as `spawn('bash', [script, docsDir, planId,
 * planPath])`, never through a shell string, with a hard timeout. Resolves
 * (never rejects) with `{ exitCode, output, stderr }` so a script failure is
 * reported in the write response rather than thrown. `output` is stdout and
 * stderr combined; `stderr` is kept separately so warnings can be pulled out
 * of it.
 * @param {Function} spawnFn
 * @param {string} script
 * @param {string} docsDir
 * @param {string} planId
 * @param {string} planPath
 * @param {number} timeoutMs
 * @returns {Promise<{ exitCode: number|null, output: string, stderr: string }>}
 */
function runRecordTreeScript(spawnFn, script, docsDir, planId, planPath, timeoutMs) {
  return new Promise((resolve) => {
    let finished = false;
    let stdout = '';
    let stderr = '';
    const child = spawnFn('bash', [script, docsDir, planId, planPath]);

    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // best effort
      }
      finish({
        exitCode: null,
        output: `${stdout}${stderr}\n[record tree script timed out after ${timeoutMs}ms]`,
        stderr,
      });
    }, timeoutMs);

    if (child.stdout) child.stdout.on('data', (d) => { stdout += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      finish({ exitCode: null, output: `${stdout}${stderr}\n${String((err && err.message) || err)}`, stderr });
    });
    child.on('close', (code) => {
      finish({ exitCode: code, output: stdout + stderr, stderr });
    });
  });
}

/**
 * stderr lines mentioning "warning" (case-insensitive), surfaced to the
 * write response separately from the raw combined output.
 * @param {string} stderrText
 * @returns {string[]}
 */
function extractWarnings(stderrText) {
  return String(stderrText || '')
    .split('\n')
    .filter((line) => /warning/i.test(line));
}

/**
 * Replaces only the front matter block (the text between the first two
 * `---` lines) of a lane record file with `innerFrontMatter`, keeping
 * everything from the closing `---` onward byte for byte. Returns null when
 * `fileText` does not look like a front-matter file (so the caller can skip
 * it rather than corrupt it). `fullFrontMatterBlock` is Lane 1's
 * renderLaneSeeds output for one lane: the complete `---`-delimited block
 * (opening delimiter through closing delimiter) plus a trailing newline,
 * ready to drop in as-is; only its own trailing newline run is trimmed so
 * concatenating it with `rest` (which already starts with the file's own
 * blank line) does not double that separator.
 * @param {string} fileText
 * @param {string} fullFrontMatterBlock
 * @returns {string|null}
 */
function replaceLaneFrontMatter(fileText, fullFrontMatterBlock) {
  if (!fileText.startsWith('---')) return null;
  const closingNewlineIdx = fileText.indexOf('\n---', 3);
  if (closingNewlineIdx === -1) return null;
  const closingMarkerEnd = closingNewlineIdx + 1 + 3; // past the closing '---'
  const rest = fileText.slice(closingMarkerEnd);
  const block = String(fullFrontMatterBlock || '').replace(/\n+$/, '');
  return `${block}${rest}`;
}

/**
 * @param {any[]} overrides
 * @returns {string}
 */
function renderOverrides(overrides) {
  const lines = ['# Planner overrides', '', `Written ${new Date().toISOString()}`, ''];
  for (const o of overrides) {
    lines.push(`- slotId: ${o && o.slotId}`);
    lines.push(`  code: ${o && o.code}`);
    lines.push(`  message: ${o && o.message}`);
    lines.push(`  keptAt: ${o && o.keptAt}`);
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * @returns {string} a colon-free UTC timestamp safe for a filename.
 */
function fileStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/**
 * @param {string} layoutsPath
 * @returns {Record<string, { layout: any, savedAt: string }>}
 */
function loadLayoutsStore(layoutsPath) {
  try {
    const raw = fs.readFileSync(layoutsPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} method
 */
function serveLanePlannerPage(res, method) {
  const filePath = path.join(DASHBOARD_DIR, 'lane-planner', 'index.html');
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(method === 'HEAD' ? undefined : data);
  });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handleTargets(res, deps) {
  try {
    const dirs = enumerateFenceRoots(deps.fence);
    sendJson(res, 200, { dirs });
  } catch (err) {
    sendJson(res, 500, { error: String((err && err.message) || err) });
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handlePlans(res, url, deps) {
  const dir = url.searchParams.get('dir');
  if (!dir) {
    sendJson(res, 400, { error: 'dir is required' });
    return;
  }
  const check = resolveFenced(dir, deps.fence);
  if (!check.ok) {
    sendJson(res, 400, { error: 'dir is outside the allowed fence' });
    return;
  }
  let entries;
  try {
    entries = fs.readdirSync(check.resolved, { withFileTypes: true });
  } catch (err) {
    sendJson(res, 400, { error: `cannot read dir: ${String((err && err.message) || err)}` });
    return;
  }
  const plans = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^PLAN-.*\.md$/.test(entry.name)) continue;
    const fullPath = path.join(check.resolved, entry.name);
    let text;
    try {
      text = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }
    const titleMatch = /^#\s+(.+)$/m.exec(text);
    const title = titleMatch ? titleMatch[1].trim() : entry.name;
    const lanes = [];
    const laneRe = /^###\s+Lane\s+([A-Za-z0-9]+):\s*(.+)$/gm;
    let m;
    while ((m = laneRe.exec(text))) {
      lanes.push({ id: `L${m[1]}`, title: m[2].trim() });
    }
    plans.push({ path: fullPath, title, lanes });
  }
  sendJson(res, 200, { plans });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handlePlan(res, url, deps) {
  const p = url.searchParams.get('path');
  if (!p) {
    sendJson(res, 400, { error: 'path is required' });
    return;
  }
  const check = resolveFenced(p, deps.fence);
  if (!check.ok) {
    sendJson(res, 400, { error: 'path is outside the allowed fence' });
    return;
  }
  let text;
  try {
    text = fs.readFileSync(check.resolved, 'utf8');
  } catch {
    sendJson(res, 404, { error: 'plan not found' });
    return;
  }
  sendJson(res, 200, { path: check.resolved, text, sha256: sha256(text) });
}

export const KNOWN_STATES = ['planned', 'running', 'landed', 'reviewed', 'merged', 'deployed', 'blocked'];

/**
 * Strips one outer pair of double quotes (or single quotes).
 * @param {string} s
 * @returns {string}
 */
export function stripQuotes(s) {
  if (!s || typeof s !== 'string') return '';
  const trimmed = s.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parses front matter from lane file content using the same rules as lane-board.mjs.
 * @param {string} content
 * @returns {{ attrs: Record<string, string>, body: string, malformed: boolean }}
 */
export function parseLaneFrontMatter(content) {
  const lines = content.split(/\r?\n/);
  if ((lines[0] || '').trim() !== '---') {
    return { attrs: {}, body: content, malformed: false };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { attrs: {}, body: content, malformed: true };
  }
  const attrs = {};
  for (const line of lines.slice(1, end)) {
    const m = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (m) {
      attrs[m[1]] = stripQuotes(m[2].trim());
    }
  }
  const body = lines.slice(end + 1).join('\n');
  return { attrs, body, malformed: false };
}

/**
 * Parses a log filename into { file, stamp, laneId, title }.
 * @param {string} fileName
 * @returns {{ file: string, stamp: string|null, laneId: string|null, title: string }}
 */
export function parseLogFileName(fileName) {
  const base = fileName.replace(/\.md$/, '');
  const stampMatch = /^(\d{4}(?:-\d{2}-\d{2}|\d{4})(?:T[0-9:-]+Z?)?)-(.*)$/.exec(base);
  if (!stampMatch) {
    return { file: fileName, stamp: null, laneId: null, title: base };
  }
  const stamp = stampMatch[1];
  const remainder = stampMatch[2];
  const laneMatch = /^([A-Za-z0-9_]+)-(.*)$/.exec(remainder);
  if (laneMatch) {
    return {
      file: fileName,
      stamp,
      laneId: laneMatch[1],
      title: laneMatch[2],
    };
  }
  if (/^L[0-9]+$/i.test(remainder)) {
    return {
      file: fileName,
      stamp,
      laneId: remainder,
      title: remainder,
    };
  }
  return {
    file: fileName,
    stamp,
    laneId: null,
    title: remainder,
  };
}

/**
 * Handles GET /api/lane-planner/run?path=<runTreePath>
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handleRun(res, url, deps) {
  const p = url.searchParams.get('path');
  if (!p) {
    sendJson(res, 400, { error: 'path is required' });
    return;
  }
  const check = resolveFenced(p, deps.fence);
  if (!check.ok) {
    sendJson(res, 400, { error: 'path is outside the allowed fence' });
    return;
  }
  const resolved = check.resolved;
  const parentDir = path.dirname(resolved);
  if (path.basename(parentDir) !== 'runs') {
    sendJson(res, 400, { error: 'path must end in a runs/<id> folder' });
    return;
  }
  const id = path.basename(resolved);
  if (!id || id === '.' || id === '..' || id === 'runs') {
    sendJson(res, 400, { error: 'path must end in a runs/<id> folder' });
    return;
  }

  const lanesDir = path.join(resolved, 'lanes');
  if (!isExistingDir(lanesDir)) {
    sendJson(res, 404, { error: 'run tree has no lanes directory' });
    return;
  }

  const indexPath = path.join(resolved, 'INDEX.md');
  let board = null;
  let planPath = null;
  if (fs.existsSync(indexPath)) {
    try {
      const indexContent = fs.readFileSync(indexPath, 'utf8');
      const boardMatch = /^Lane board:\s*(.*)$/m.exec(indexContent);
      if (boardMatch && boardMatch[1].trim()) {
        board = boardMatch[1].trim();
      }
      const planMatch = /^(?:Plan|Plan path|Plan file):\s*(.*)$/im.exec(indexContent);
      if (planMatch && planMatch[1].trim()) {
        planPath = planMatch[1].trim();
      } else {
        const readFirstMatch = /^Read first:\s*([^\s,]+)/im.exec(indexContent);
        if (readFirstMatch && readFirstMatch[1].trim()) {
          planPath = readFirstMatch[1].trim();
        }
      }
    } catch {
      // best effort
    }
  }

  if (planPath) {
    const linkMatch = /\[.*?\]\((.*?)\)/.exec(planPath);
    if (linkMatch) planPath = linkMatch[1];
    planPath = stripQuotes(planPath);
  } else {
    const docsDir = path.dirname(parentDir);
    const planId = path.basename(resolved);
    planPath = path.join(docsDir, `PLAN-${planId}.md`);
  }

  let entries = [];
  try {
    entries = fs.readdirSync(lanesDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const laneFiles = entries.filter((e) => e.isFile() && e.name.endsWith('.md'));
  laneFiles.sort((a, b) => {
    const numA = parseInt((a.name.match(/\d+/) || [Infinity])[0], 10);
    const numB = parseInt((b.name.match(/\d+/) || [Infinity])[0], 10);
    if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) {
      return numA - numB;
    }
    return a.name.localeCompare(b.name);
  });

  const lanes = [];
  for (const entry of laneFiles) {
    const laneFilePath = path.join(lanesDir, entry.name);
    let fileText = '';
    try {
      fileText = fs.readFileSync(laneFilePath, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseLaneFrontMatter(fileText);
    const fallbackId = entry.name.replace(/\.md$/, '');
    const laneId = parsed.attrs.id || parsed.attrs.lane || fallbackId;
    let state = parsed.attrs.state || 'unknown';
    if (parsed.malformed) {
      state = 'unknown';
    } else if (!KNOWN_STATES.includes(state)) {
      state = 'unknown';
    }
    const laneObj = {
      id: laneId,
      title: parsed.attrs.title || '',
      state,
      model: parsed.attrs.model || null,
      runner: parsed.attrs.runner || null,
      worktree: parsed.attrs.worktree || null,
      review: parsed.attrs.review || null,
      dependsOn: parsed.attrs.dependsOn || parsed.attrs.depends_on || null,
      updated: parsed.attrs.updated || null,
    };
    if (parsed.malformed) {
      laneObj.warning = 'malformed front matter';
    }
    lanes.push(laneObj);
  }

  const logsDir = path.join(resolved, 'logs');
  let logs = [];
  if (isExistingDir(logsDir)) {
    let logEntries = [];
    try {
      logEntries = fs.readdirSync(logsDir, { withFileTypes: true });
    } catch {
      logEntries = [];
    }
    const logFiles = logEntries.filter((e) => e.isFile() && !e.name.startsWith('.'));
    logFiles.sort((a, b) => a.name.localeCompare(b.name));
    logs = logFiles.map((e) => parseLogFileName(e.name));
  }

  sendJson(res, 200, {
    runTreePath: resolved,
    planPath,
    lanes,
    logs,
    board,
  });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handleLayoutsList(res, deps) {
  const store = loadLayoutsStore(deps.layoutsPath);
  const layouts = Object.keys(store)
    .sort()
    .map((name) => ({ name, savedAt: store[name] && store[name].savedAt }));
  sendJson(res, 200, { layouts });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} name
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handleLayoutGet(res, name, deps) {
  if (!LAYOUT_NAME_RE.test(name)) {
    sendJson(res, 400, { error: 'invalid layout name' });
    return;
  }
  const store = loadLayoutsStore(deps.layoutsPath);
  const rec = store[name];
  if (!rec) {
    sendJson(res, 404, { error: 'layout not found' });
    return;
  }
  sendJson(res, 200, rec.layout);
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} name
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handleLayoutPut(req, res, name, deps) {
  if (!enforceMutationGuard(req, res, deps)) return;
  if (!LAYOUT_NAME_RE.test(name)) {
    sendJson(res, 400, { error: 'invalid layout name' });
    return;
  }
  let body;
  try {
    body = await readJsonBody(req, MAX_BODY_BYTES);
  } catch (err) {
    sendBodyError(res, err);
    return;
  }
  const store = loadLayoutsStore(deps.layoutsPath);
  const savedAt = new Date().toISOString();
  store[name] = { layout: body, savedAt };
  try {
    writeFileAtomic(deps.layoutsPath, JSON.stringify(store, null, 2));
  } catch (err) {
    sendJson(res, 500, { error: String((err && err.message) || err) });
    return;
  }
  sendJson(res, 200, { name, savedAt });
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} name
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handleLayoutDelete(req, res, name, deps) {
  if (!enforceMutationGuard(req, res, deps)) return;
  if (!LAYOUT_NAME_RE.test(name)) {
    sendJson(res, 400, { error: 'invalid layout name' });
    return;
  }
  const store = loadLayoutsStore(deps.layoutsPath);
  if (!(name in store)) {
    sendJson(res, 404, { error: 'layout not found' });
    return;
  }
  delete store[name];
  try {
    writeFileAtomic(deps.layoutsPath, JSON.stringify(store, null, 2));
  } catch (err) {
    sendJson(res, 500, { error: String((err && err.message) || err) });
    return;
  }
  sendJson(res, 200, { deleted: true, name });
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handlePreview(req, res, deps) {
  if (!enforceMutationGuard(req, res, deps)) return;

  let body;
  try {
    body = await readJsonBody(req, MAX_BODY_BYTES);
  } catch (err) {
    sendBodyError(res, err);
    return;
  }

  const layout = body && body.layout;
  const layoutError = validateLayout(layout);
  if (layoutError) {
    sendJson(res, 400, { error: layoutError });
    return;
  }

  const generator = await deps.loadGenerator();
  if (!generator) {
    sendJson(res, 503, { error: 'generator module missing' });
    return;
  }

  // The fence check validates layout.targetDocsDir via realpath (catching a
  // ".." segment or a symlink escape); the raw value is still what gets
  // used to build targetPath/runTreePath below, byte-identical to Lane 1's
  // own derivePaths, since fs operations resolve it to the same real
  // location the fence just proved is safe.
  const docsCheck = resolveFenced(layout.targetDocsDir, deps.fence);
  if (!docsCheck.ok) {
    sendJson(res, 400, { error: 'target docs dir is outside the allowed fence' });
    return;
  }

  const targetCheck = resolveTargetPath(layout, deps.fence);
  if (!targetCheck.ok) {
    sendJson(res, 400, { error: targetCheck.error });
    return;
  }
  const targetPath = targetCheck.targetPath;

  const exists = fs.existsSync(targetPath);
  if (layout.mode === 'update' && !exists) {
    sendJson(res, 400, { error: 'existing plan not found' });
    return;
  }

  let existingText = null;
  let currentSha = null;
  if (exists) {
    try {
      existingText = fs.readFileSync(targetPath, 'utf8');
      currentSha = sha256(existingText);
    } catch (err) {
      sendJson(res, 500, { error: String((err && err.message) || err) });
      return;
    }
  }

  try {
    const payload = buildPreviewPayload(layout, generator, targetPath, exists, currentSha, existingText, deps.runTreeScript);
    sendJson(res, 200, payload);
  } catch (err) {
    sendJson(res, 500, { error: `generator failed: ${String((err && err.message) || err)}` });
  }
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof resolveDeps>} deps
 */
async function handleWrite(req, res, deps) {
  if (!enforceMutationGuard(req, res, deps)) return;

  let body;
  try {
    body = await readJsonBody(req, MAX_BODY_BYTES);
  } catch (err) {
    sendBodyError(res, err);
    return;
  }

  const layout = body && body.layout;
  const confirm = body && body.confirm === true;
  const providedSha = body && body.sha256;

  const layoutError = validateLayout(layout);
  if (layoutError) {
    sendJson(res, 400, { error: layoutError });
    return;
  }

  const generator = await deps.loadGenerator();
  if (!generator) {
    sendJson(res, 503, { error: 'generator module missing' });
    return;
  }

  const docsCheck = resolveFenced(layout.targetDocsDir, deps.fence);
  if (!docsCheck.ok) {
    sendJson(res, 400, { error: 'target docs dir is outside the allowed fence' });
    return;
  }

  const targetCheck = resolveTargetPath(layout, deps.fence);
  if (!targetCheck.ok) {
    sendJson(res, 400, { error: targetCheck.error });
    return;
  }
  const targetPath = targetCheck.targetPath;

  const exists = fs.existsSync(targetPath);
  if (layout.mode === 'update' && !exists) {
    sendJson(res, 400, { error: 'existing plan not found' });
    return;
  }

  // sha256 is null, and confirm is ignored, when the target does not exist:
  // there is nothing to overwrite, so the route just renders fresh from the
  // layout it received. When it does exist, the overwrite guard applies: no
  // write without confirm: true AND the sha256 of the file exactly as it
  // was when the preview was produced. Anything else, including a missing
  // sha256, is a mismatch: 409 with a fresh preview, never a write.
  let existingText = null;
  let currentSha = null;
  if (exists) {
    try {
      existingText = fs.readFileSync(targetPath, 'utf8');
      currentSha = sha256(existingText);
    } catch (err) {
      sendJson(res, 500, { error: String((err && err.message) || err) });
      return;
    }
    if (!confirm || providedSha !== currentSha) {
      try {
        const fresh = buildPreviewPayload(layout, generator, targetPath, exists, currentSha, existingText, deps.runTreeScript);
        sendJson(res, 409, { error: 'confirmation required or sha256 mismatch', preview: fresh });
      } catch (err) {
        sendJson(res, 500, { error: `generator failed: ${String((err && err.message) || err)}` });
      }
      return;
    }
  }

  let finalText;
  try {
    finalText = layout.mode === 'update'
      ? generator.renderLanesPatch(existingText || '', layout).text
      : generator.renderNewPlan(layout);
  } catch (err) {
    sendJson(res, 500, { error: `generator failed: ${String((err && err.message) || err)}` });
    return;
  }

  try {
    writeFileAtomic(targetPath, finalText);
  } catch (err) {
    sendJson(res, 500, { error: `write failed: ${String((err && err.message) || err)}` });
    return;
  }

  const runTreePath = deriveRunTreePath(layout);
  const lanesDir = path.join(runTreePath, 'lanes');

  // Lane 1's renderLaneSeeds returns an array of { fileName, frontMatter },
  // one per layout.lanes entry; frontMatter is the complete "---"-delimited
  // block plus a trailing newline, ready to drop straight in. Read it, and
  // note which of those files already exist, BEFORE the script runs (the
  // script is what creates a lane file for the first time), so a
  // pre-existing lane file is never touched.
  let seeds = [];
  try {
    const raw = generator.renderLaneSeeds(layout, layout.planId);
    seeds = Array.isArray(raw)
      ? raw.filter((s) => s && typeof s.fileName === 'string' && typeof s.frontMatter === 'string')
      : [];
  } catch {
    seeds = [];
  }
  const preExistingLaneFiles = new Set(
    seeds.map((s) => s.fileName).filter((fileName) => fs.existsSync(path.join(lanesDir, fileName)))
  );

  // The record tree script's docs-dir argument is layout.targetDocsDir, the
  // same raw value used to derive targetPath/runTreePath above, matching
  // Lane 1's generator exactly.
  const scriptResult = await runRecordTreeScript(
    deps.spawn, deps.runTreeScript, layout.targetDocsDir, layout.planId, targetPath, SCRIPT_TIMEOUT_MS
  );

  const written = [targetPath];
  // Declared here (before either loop below needs it) so both the lane-seed
  // loop and the orders loop can add their own lines to the same array that
  // ends up in the response, alongside whatever the record tree script
  // itself printed to stderr.
  const scriptWarnings = extractWarnings(scriptResult.stderr);
  const ordersSkipped = [];

  // Seed the front matter of every lane file the script just created (never
  // one that already existed before this write). The script's own body
  // (work order / result / review placeholders) is left byte for byte.
  for (const seed of seeds) {
    if (preExistingLaneFiles.has(seed.fileName)) continue;
    const laneFilePath = path.join(lanesDir, seed.fileName);
    if (!isInsideDir(laneFilePath, lanesDir)) {
      scriptWarnings.push(`lane seed skipped: path escapes the run tree (${seed.fileName})`);
      continue;
    }
    if (!fs.existsSync(laneFilePath)) continue; // the script did not create this one
    let fileText;
    try {
      fileText = fs.readFileSync(laneFilePath, 'utf8');
    } catch {
      continue;
    }
    const replaced = replaceLaneFrontMatter(fileText, seed.frontMatter);
    if (replaced == null) continue;
    try {
      writeFileAtomic(laneFilePath, replaced);
      written.push(laneFilePath);
    } catch {
      // best effort: the plan file and run tree already landed
    }
  }

  if (Array.isArray(layout.overrides) && layout.overrides.length > 0) {
    try {
      const decisionsDir = path.join(runTreePath, 'decisions');
      fs.mkdirSync(decisionsDir, { recursive: true });
      const overridesPath = path.join(decisionsDir, `${fileStamp()}-planner-overrides.md`);
      writeFileAtomic(overridesPath, renderOverrides(layout.overrides));
      written.push(overridesPath);
    } catch {
      // best effort: the plan file and run tree already landed; the
      // overrides note is a courtesy record, not load-bearing.
    }
  }

  // One work order per lane, compiled from the lane block plus the
  // execution envelope, so the kickoff chat never assembles orders by hand.
  // Guarded with typeof so a generator built before Lane 2 lands (or any
  // future generator that drops the export) still writes the plan with no
  // orders and no error: renderWorkOrder is a bonus on top of the plan
  // write, never a precondition for it.
  //
  // Orders follow the same rule as lane-file seeding above: written only
  // when the file does not already exist, never overwritten, so a hand
  // edited order is never clobbered by a later save. An existing order's
  // path is reported separately in `ordersSkipped` rather than silently
  // dropped. Orders are attempted only after the record tree script exits
  // 0: a non-zero exit means the run tree itself may be incomplete or
  // wrong, so writing orders into it would be writing into a possibly
  // broken tree; that skip is called out as its own scriptWarnings line
  // rather than left to look like nothing happened. The file name is the
  // lane's own id string, `${lane.id}.md`, never a position-derived
  // number, so a non-numeric lane id can never collide with another lane's
  // file. Each order's write is best effort: a throw here (render or
  // write) is swallowed and never fails the overall write, since the plan
  // file and run tree have already landed by this point. layout.lanes was
  // already checked by validateLayout above: every present lane has a
  // string id matching LANE_ID_RE, so `${lane.id}.md` can never itself
  // contain a path separator or a ".." segment; the isInsideDir check just
  // below is defense in depth against a future validateLayout regression
  // or an id that reaches here some other way, not the primary guard.
  if (scriptResult.exitCode !== 0) {
    scriptWarnings.push('orders skipped: record tree script exited non-zero');
  } else if (typeof generator.renderWorkOrder === 'function' && Array.isArray(layout.lanes)) {
    const ordersDir = path.join(runTreePath, 'orders');
    for (const lane of layout.lanes) {
      if (!lane || typeof lane.id !== 'string' || lane.id.length === 0) continue; // empty slot
      const orderPath = path.join(ordersDir, `${lane.id}.md`);
      if (!isInsideDir(orderPath, ordersDir)) {
        scriptWarnings.push(`order write skipped: path escapes the run tree (${lane.id})`);
        continue;
      }
      if (fs.existsSync(orderPath)) {
        ordersSkipped.push(orderPath);
        continue;
      }
      try {
        const orderText = generator.renderWorkOrder(layout, lane, targetPath, runTreePath);
        if (typeof orderText !== 'string') continue;
        writeFileAtomic(orderPath, orderText);
        written.push(orderPath);
      } catch {
        // best effort: the plan file and run tree already landed
      }
    }
  }

  sendJson(res, 200, {
    planPath: targetPath,
    runTreePath,
    scriptExitCode: scriptResult.exitCode,
    scriptOutput: scriptResult.output,
    scriptWarnings,
    written,
    ordersSkipped,
  });
}

/**
 * Routes every Lane Planner request (the /lane-planner page and every
 * /api/lane-planner/* route). Returns true when it handled the request, so
 * the caller (http-server.js) stops processing; false otherwise. No
 * Access-Control-* header is ever sent by this module: there is no CORS
 * support, by design, so a cross-origin browser request fails its own
 * preflight over the required X-Lane-Planner header before it ever reaches
 * the mutation guard above.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {any} rawDeps
 * @returns {boolean}
 */
export function handleLanePlannerRequest(req, res, rawDeps) {
  const deps = resolveDeps(rawDeps);
  const method = req.method || 'GET';
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;

  if (pathname === '/lane-planner' || pathname === '/lane-planner/') {
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return true;
    }
    serveLanePlannerPage(res, method);
    return true;
  }

  if (!pathname.startsWith('/api/lane-planner')) return false;

  const fail = (err) => sendJson(res, 500, { error: String((err && err.message) || err) });

  if (pathname === '/api/lane-planner/targets' && method === 'GET') {
    if (!enforceReadGuard(req, res, deps)) return true;
    handleTargets(res, deps).catch(fail);
    return true;
  }

  if (pathname === '/api/lane-planner/plans' && method === 'GET') {
    if (!enforceReadGuard(req, res, deps)) return true;
    handlePlans(res, url, deps).catch(fail);
    return true;
  }

  if (pathname === '/api/lane-planner/plan' && method === 'GET') {
    if (!enforceReadGuard(req, res, deps)) return true;
    handlePlan(res, url, deps).catch(fail);
    return true;
  }

  if (pathname === '/api/lane-planner/run' && method === 'GET') {
    if (!enforceReadGuard(req, res, deps)) return true;
    handleRun(res, url, deps).catch(fail);
    return true;
  }

  if (pathname === '/api/lane-planner/layouts' && method === 'GET') {
    if (!enforceReadGuard(req, res, deps)) return true;
    handleLayoutsList(res, deps).catch(fail);
    return true;
  }

  const layoutMatch = /^\/api\/lane-planner\/layouts\/([^/]+)$/.exec(pathname);
  if (layoutMatch) {
    let name;
    try {
      name = decodeURIComponent(layoutMatch[1]);
    } catch {
      sendJson(res, 400, { error: 'invalid layout name' });
      return true;
    }
    if (method === 'GET') {
      if (!enforceReadGuard(req, res, deps)) return true;
      handleLayoutGet(res, name, deps).catch(fail);
      return true;
    }
    if (method === 'PUT') {
      handleLayoutPut(req, res, name, deps).catch(fail);
      return true;
    }
    if (method === 'DELETE') {
      handleLayoutDelete(req, res, name, deps).catch(fail);
      return true;
    }
    sendJson(res, 404, { error: 'not found' });
    return true;
  }

  if (pathname === '/api/lane-planner/preview' && method === 'POST') {
    handlePreview(req, res, deps).catch(fail);
    return true;
  }

  if (pathname === '/api/lane-planner/write' && method === 'POST') {
    handleWrite(req, res, deps).catch(fail);
    return true;
  }

  sendJson(res, 404, { error: 'not found' });
  return true;
}
