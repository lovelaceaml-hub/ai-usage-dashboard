// @ts-check
/**
 * collector/results/prices.js
 *
 * Monthly plan prices for the Results tab: defaults from defaults.js, or the
 * values Anthony saved through PUT /api/results/prices, stored in
 * <dataDir>/subscription-prices.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PRICES, PRICE_MAX, PRICE_MIN, PRICES_FILE_NAME } from './defaults.js';

const PROVIDERS = /** @type {const} */ (['claude', 'codex', 'antigravity']);

/**
 * @param {string} dataDir
 * @returns {string}
 */
export function pricesPath(dataDir) {
  return path.join(dataDir, PRICES_FILE_NAME);
}

/**
 * Validates a price body. Every provider is required, each a finite JSON
 * number from PRICE_MIN to PRICE_MAX. Unknown keys are refused.
 * @param {any} body
 * @returns {{ ok: true, prices: {claude:number, codex:number, antigravity:number} } | { ok: false, error: string }}
 */
export function validatePrices(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'body must be an object with claude, codex and antigravity prices' };
  }
  for (const key of Object.keys(body)) {
    if (!PROVIDERS.includes(/** @type {any} */ (key))) return { ok: false, error: `unknown price key: ${key.slice(0, 40)}` };
  }
  /** @type {any} */
  const prices = {};
  for (const p of PROVIDERS) {
    const v = body[p];
    if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, error: `${p} price must be a number` };
    if (v < PRICE_MIN || v > PRICE_MAX) return { ok: false, error: `${p} price must be from ${PRICE_MIN} to ${PRICE_MAX}` };
    prices[p] = Math.round(v * 100) / 100;
  }
  return { ok: true, prices };
}

/**
 * Current prices. A missing, unreadable or invalid file falls back to the
 * defaults (source "default").
 * @param {string} dataDir
 * @returns {{currency: 'USD', claude: number, codex: number, antigravity: number, source: 'default'|'edited'}}
 */
export function readPrices(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(pricesPath(dataDir), 'utf8'));
    const v = validatePrices({ claude: raw.claude, codex: raw.codex, antigravity: raw.antigravity });
    if (v.ok) return { currency: 'USD', ...v.prices, source: 'edited' };
  } catch {
    // no saved prices yet
  }
  return { currency: 'USD', ...DEFAULT_PRICES, source: 'default' };
}

/**
 * Saves validated prices atomically (temp file in the same directory, then
 * rename), so a failed write never leaves a partial file.
 * @param {string} dataDir
 * @param {{claude:number, codex:number, antigravity:number}} prices
 */
export function writePrices(dataDir, prices) {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = pricesPath(dataDir);
  const tmp = path.join(dataDir, `.subscription-prices-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
  const content = JSON.stringify(
    { claude: prices.claude, codex: prices.codex, antigravity: prices.antigravity, savedAt: new Date().toISOString() },
    null,
    2
  ) + '\n';
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ }
    throw err;
  }
}
