// @ts-check
/**
 * collector/providers/gemini.js
 *
 * Data-source provider for Gemini CLI / Gemini Code Assist usage. See
 * collector/providers/INTERFACE.md for the contract and docs/DATA-SOURCES.md
 * for where every field comes from.
 *
 * Never imports another provider or dashboard code. Never logs secrets. Never refreshes
 * OAuth tokens — the Gemini CLI owns that; we go stale and wait.
 */
import { ProviderError } from "../lib/provider-error.js";

// -------------------------------------------------------------------------------------
// Parse-error counter (Hard rule #3: tolerate unknown/missing fields, surface a counter,
// never crash). Reset on read, per INTERFACE.md guidance.
// -------------------------------------------------------------------------------------
let parseErrorCount = 0;

/** @returns {number} malformed-bucket count observed since the last call; resets to 0. */
export function getParseErrors() {
  const n = parseErrorCount;
  parseErrorCount = 0;
  return n;
}

/**
 * POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota — the
 * authoritative source for per-model remaining-fraction quota buckets.
 *
 * Auth: Bearer token from ~/.gemini/oauth_creds.json. If expiry_date (epoch ms)
 * is past, throw ProviderError("auth") — NEVER refresh it ourselves.
 *
 * @param {object} ctx
 * @returns {Promise<{windows: object[], meta: object, source: string}>}
 */
export async function collectLimits(ctx) {
  const raw = await readCredentials(ctx);
  const creds = parseCredentials(raw);

  const accessToken = creds.access_token;
  if (!accessToken || typeof accessToken !== "string") {
    throw new ProviderError("auth", "no Gemini OAuth access token found in ~/.gemini/oauth_creds.json");
  }

  const expiryDate = creds.expiry_date;
  if (typeof expiryDate === "number" && expiryDate < Date.now()) {
    throw new ProviderError("auth", "token expired; waiting for Gemini CLI to refresh it");
  }

  let res;
  try {
    res = await fetch("https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
  } catch (err) {
    throw new ProviderError("network", `failed to reach Gemini quota endpoint: ${err.message}`);
  }

  if (res.status === 401 || res.status === 403) {
    throw new ProviderError(
      "auth",
      `Gemini quota endpoint returned HTTP ${res.status} (token likely expired)`
    );
  }
  if (res.status === 429) {
    const retryAfterHeader = res.headers?.get?.("retry-after");
    const parsed = Number.parseInt(retryAfterHeader, 10);
    throw new ProviderError("rate_limited", "Gemini quota endpoint rate-limited us (429)", {
      retryAfterSec: Number.isFinite(parsed) && parsed > 0 ? parsed : 300,
    });
  }
  if (!res.ok) {
    throw new ProviderError("network", `Gemini quota endpoint returned HTTP ${res.status}`);
  }

  let body;
  try {
    body = await res.json();
  } catch (err) {
    throw new ProviderError("format", `Gemini quota endpoint returned non-JSON body: ${err.message}`);
  }

  return parseQuotaResponse(body);
}

/**
 * Reads and returns the raw content of ~/.gemini/oauth_creds.json via ctx.secrets.readFile.
 *
 * @param {object} ctx
 * @returns {Promise<string>}
 */
async function readCredentials(ctx) {
  try {
    return await ctx.secrets.readFile("~/.gemini/oauth_creds.json");
  } catch (err) {
    throw new ProviderError(
      "auth",
      `cannot read ~/.gemini/oauth_creds.json: ${err.message}`
    );
  }
}

/**
 * Parses a JSON credentials string, throwing ProviderError("format") on bad JSON.
 *
 * @param {string} raw
 * @returns {object}
 */
function parseCredentials(raw) {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ProviderError(
      "format",
      `~/.gemini/oauth_creds.json is not valid JSON: ${err.message}`
    );
  }
}

/**
 * Parses the retrieveUserQuota response body into the provider's standard
 * { windows, meta, source } shape.
 *
 * Expected response shape:
 * ```json
 * {
 *   "userQuota": {
 *     "quotaBuckets": [
 *       {
 *         "modelId": "gemini-2.5-flash",
 *         "remainingFraction": 0.85,
 *         "resetTime": "2026-07-16T12:00:00Z"
 *       }
 *     ]
 *   }
 * }
 * ```
 *
 * Exported (pure) for tests.
 *
 * @param {object} body
 * @returns {{windows: object[], meta: object, source: string}}
 */
export function parseQuotaResponse(body) {
  const buckets = body?.userQuota?.quotaBuckets;
  if (!Array.isArray(buckets)) {
    // Tolerate an empty/unexpected response shape — return zero windows, not a crash.
    if (buckets === undefined || buckets === null) {
      return { windows: [], meta: {}, source: "quota_api" };
    }
    throw new ProviderError("format", "Gemini quota response missing userQuota.quotaBuckets array");
  }

  const windows = [];
  for (const bucket of buckets) {
    if (!bucket || typeof bucket !== "object") {
      parseErrorCount++;
      continue;
    }

    const modelId = typeof bucket.modelId === "string" ? bucket.modelId : null;
    const remainingFraction = typeof bucket.remainingFraction === "number" ? bucket.remainingFraction : null;

    if (remainingFraction == null) {
      parseErrorCount++;
      continue;
    }

    const utilization = (1 - remainingFraction) * 100;
    const resetsAt = typeof bucket.resetTime === "string" ? bucket.resetTime : null;

    windows.push({
      key: modelId || "unknown",
      label: prettifyModelId(modelId),
      utilization,
      resetsAt,
    });
  }

  return { windows, meta: {}, source: "quota_api" };
}

/**
 * Prettifies a Gemini model ID into a human-readable label.
 * e.g. "gemini-2.5-flash" → "Gemini 2.5 Flash"
 *
 * @param {string|null} modelId
 * @returns {string}
 */
function prettifyModelId(modelId) {
  if (!modelId) return "Unknown model";
  return modelId
    .replace(/^gemini-/i, "Gemini ")
    .split("-")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

// -------------------------------------------------------------------------------------
// Events: none in v1 — Gemini CLI doesn't write local transcript files we can scan.
// -------------------------------------------------------------------------------------

/**
 * No event source available for Gemini in v1. Returns empty.
 *
 * @param {object} _ctx
 * @param {object} _cursorStore
 * @returns {Promise<{events: object[], cursors: Record<string, any>}>}
 */
export async function collectEvents(_ctx, _cursorStore) {
  return { events: [], cursors: {} };
}
