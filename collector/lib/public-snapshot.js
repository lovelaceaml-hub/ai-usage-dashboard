// @ts-check
/**
 * Builds a quota-only copy of status.json that is safe to leave the Mac.
 *
 * Nothing in the running collector imports this module: it exists so a hosted
 * page (or a cloud job) can be fed from a small file instead of from the live
 * collector API. See docs/reviews/2026-11-03-review.md, "What can leave the Mac".
 *
 * Rules:
 * - Allowlist, never blocklist. Only the provider and window fields named below
 *   are copied. Error text, hints, alerts, the dashboard URL, the menu-bar
 *   tooltip, token counts, per-model lists and latest-turn details are dropped,
 *   because they can carry file paths, host names, project names or prompts.
 * - Numbers are copied only when finite; anything else becomes null. Nothing is
 *   invented: a missing percentage or reset time stays null.
 * - Each window gets `current`: true only when its percentage is a real number
 *   and the window is not expired or suspect, and its provider is ok and not
 *   stale. A reader must treat `current: false` as unknown, not as headroom.
 */

export const PUBLIC_SNAPSHOT_SCHEMA = 1;

const MAX_TEXT = 80;
// Raw source ids look like `oauth_api` or `statusline_file`.
const SOURCE_RE = /^[a-z0-9_]{1,40}$/;

/** @param {unknown} v */
function finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** @param {unknown} v */
function isoOrNull(v) {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Short plain label: strips control characters, caps length.
 * @param {unknown} v */
function textOrNull(v) {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return clean ? clean.slice(0, MAX_TEXT) : null;
}

/**
 * @param {any} win
 * @param {{ok: boolean, stale: boolean}} provider
 */
function publicWindow(win, provider) {
  const utilization = finiteOrNull(win?.utilization);
  const expired = win?.expired === true;
  const suspect = win?.suspect === true;
  /** @type {Record<string, unknown>} */
  const out = {
    key: textOrNull(win?.key),
    label: textOrNull(win?.label),
    utilization,
    resetsAt: isoOrNull(win?.resetsAt),
    expired,
    suspect,
    current: utilization !== null && !expired && !suspect && provider.ok && !provider.stale,
  };
  const minutes = finiteOrNull(win?.windowMinutes);
  if (minutes !== null) out.windowMinutes = minutes;
  if (win?.limitReached === true) out.limitReached = true;
  return out;
}

/** @param {any} p */
function publicProvider(p) {
  const ok = p?.ok === true;
  const stale = p?.stale === true;
  const source = typeof p?.source === 'string' && SOURCE_RE.test(p.source) ? p.source : null;
  return {
    ok,
    stale,
    authFailed: p?.authFailed === true,
    lastSuccessAt: isoOrNull(p?.lastSuccessAt),
    plan: textOrNull(p?.plan),
    source,
    windows: Array.isArray(p?.windows) ? p.windows.map((w) => publicWindow(w, { ok, stale })) : [],
  };
}

/**
 * @param {any} status  parsed data/status.json (see docs/STATUS-CONTRACT.md)
 * @param {{now?: Date}} [opts]
 */
export function toPublicSnapshot(status, opts = {}) {
  const now = opts.now ?? new Date();
  /** @type {Record<string, ReturnType<typeof publicProvider>>} */
  const providers = {};
  const src = status && typeof status.providers === 'object' && status.providers ? status.providers : {};
  for (const name of Object.keys(src)) {
    // Provider names are short ids (claude, codex, antigravity, gemini).
    if (!/^[a-z0-9_-]{1,32}$/.test(name)) continue;
    providers[name] = publicProvider(src[name]);
  }
  return {
    publicSnapshotSchema: PUBLIC_SNAPSHOT_SCHEMA,
    statusSchemaVersion: finiteOrNull(status?.schemaVersion),
    generatedAt: isoOrNull(status?.generatedAt),
    exportedAt: now.toISOString(),
    providers,
  };
}
