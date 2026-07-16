/**
 * collector/providers/gemini.js
 *
 * Data-source provider for Gemini CLI / Antigravity usage. See
 * collector/providers/INTERFACE.md for the contract and docs/DATA-SOURCES.md
 * for where every field comes from.
 *
 * Never imports another provider or dashboard code. Never logs secrets. Never
 * refreshes OAuth tokens — the Gemini CLI owns that; we go stale and wait.
 */
import path from 'node:path';
import os from 'node:os';
import { ProviderError } from '../lib/provider-error.js';

const CREDS_PATH = path.join(os.homedir(), '.gemini', 'oauth_creds.json');

/**
 * Human-readable label for a Gemini model id.
 * @param {string} modelId  e.g. "gemini-2.5-pro" or "models/gemini-2.5-flash"
 * @returns {string}
 */
function labelForModel(modelId) {
  const id = String(modelId || '').toLowerCase();
  // Strip "models/" prefix if present.
  const short = id.replace(/^models\//, '');
  // Capitalise nicely: "gemini-2.5-pro" → "Gemini 2.5 Pro"
  return short
    .split(/[-_]/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * A short key for a model id (used as the window key / db key).
 * @param {string} modelId
 * @returns {string}
 */
function keyForModel(modelId) {
  return String(modelId || 'unknown').replace(/^models\//, '');
}

/**
 * Collect Gemini quota limits from the internal Cloud Code API.
 *
 * @param {object} ctx  Provider context (config, log, secrets).
 * @returns {Promise<{windows: object[], meta: object, source: string}>}
 */
export async function collectLimits(ctx) {
  let raw;
  try {
    raw = ctx.secrets.readFile(CREDS_PATH);
  } catch (err) {
    throw new ProviderError(
      'auth',
      `could not read Gemini credentials at ${CREDS_PATH}: ${(err && err.message) || err}`
    );
  }

  let creds;
  try {
    creds = JSON.parse(raw);
  } catch (err) {
    throw new ProviderError(
      'format',
      `Gemini credentials file is not valid JSON: ${err.message}`
    );
  }

  const accessToken = creds.access_token;
  if (!accessToken) {
    throw new ProviderError('auth', 'no access_token found in Gemini credentials');
  }

  // Check expiry (epoch ms).
  const expiryDate = creds.expiry_date;
  if (typeof expiryDate === 'number' && expiryDate < Date.now()) {
    throw new ProviderError(
      'auth',
      'Gemini OAuth token expired — it refreshes automatically when you use Gemini CLI or Antigravity'
    );
  }

  let res;
  try {
    res = await fetch('https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
  } catch (err) {
    throw new ProviderError(
      'network',
      `failed to reach Gemini quota endpoint: ${(err && err.message) || err}`
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw new ProviderError(
      'auth',
      `Gemini quota endpoint returned HTTP ${res.status} (token likely expired)`
    );
  }
  if (res.status === 429) {
    const retryAfterHeader = res.headers?.get?.('retry-after');
    const parsed = Number.parseInt(retryAfterHeader, 10);
    throw new ProviderError('rate_limited', 'Gemini quota endpoint rate-limited us (429)', {
      retryAfterSec: Number.isFinite(parsed) && parsed > 0 ? parsed : 300,
    });
  }
  if (!res.ok) {
    throw new ProviderError(
      'network',
      `Gemini quota endpoint returned HTTP ${res.status}`
    );
  }

  let body;
  try {
    body = await res.json();
  } catch (err) {
    throw new ProviderError(
      'format',
      `Gemini quota endpoint returned non-JSON body: ${err.message}`
    );
  }

  // The response may have different shapes. Handle known variants:
  // 1. { quotas: [ { modelId, remainingFraction, resetTime }, ... ] }
  // 2. Top-level array of quota objects
  // 3. Single quota object
  const quotas = extractQuotas(body);

  /** @type {object[]} */
  const windows = [];
  for (const q of quotas) {
    const remaining = Number(q.remainingFraction);
    if (!Number.isFinite(remaining)) continue;

    const utilization = Math.round((1 - remaining) * 100);
    const modelId = q.modelId || q.model_id || q.model || 'unknown';

    windows.push({
      key: keyForModel(modelId),
      label: labelForModel(modelId),
      utilization: Math.max(0, Math.min(100, utilization)),
      resetsAt: q.resetTime || q.reset_time || null,
    });
  }

  return {
    windows,
    meta: { source: 'quota_api' },
    source: 'quota_api',
  };
}

/**
 * Extract quota objects from the API response, tolerating several known shapes.
 * @param {any} body
 * @returns {Array<Record<string, any>>}
 */
function extractQuotas(body) {
  if (!body) return [];

  // Shape 1: { quotas: [...] }  or  { userQuotas: [...] }
  if (Array.isArray(body.quotas)) return body.quotas;
  if (Array.isArray(body.userQuotas)) return body.userQuotas;

  // Shape 2: top-level array
  if (Array.isArray(body)) return body;

  // Shape 3: single object with remainingFraction
  if (typeof body.remainingFraction === 'number') return [body];

  // Shape 4: nested under a key we haven't seen — scan for arrays of objects
  // with remainingFraction.
  for (const val of Object.values(body)) {
    if (Array.isArray(val) && val.length > 0 && typeof val[0].remainingFraction === 'number') {
      return val;
    }
  }

  return [];
}

/**
 * Collect per-turn events from Gemini. Not available in v1 — returns empty.
 *
 * @param {object} _ctx
 * @param {object} _cursors
 * @returns {Promise<{events: any[], cursors: object}>}
 */
export async function collectEvents(_ctx, _cursors) {
  return { events: [], cursors: {} };
}
