// @ts-check
/**
 * collector/results/defaults.js
 *
 * Constants for the Results tab data (GET /api/results, PUT /api/results/prices).
 * See docs/PLAN-2026-10-RESULTS-TAB.md, "Settled interfaces".
 */

/** The orchestrator usage log: one row per helper dispatch. Read only. */
export const LEDGER_PATH = '/Users/anthony/Projects/docs/orchestrator-ledger.csv';

/** File name (inside the collector's data directory) holding edited plan prices. */
export const PRICES_FILE_NAME = 'subscription-prices.json';

/** Monthly subscription prices in USD, used until Anthony edits them on the tab. */
export const DEFAULT_PRICES = Object.freeze({
  claude: 200,
  codex: 100,
  antigravity: 19.99,
});

/** Inclusive bounds for an edited monthly price. */
export const PRICE_MIN = 0;
export const PRICE_MAX = 10000;

/** Allowed values for the `days` query parameter; anything else falls back to the default. */
export const ALLOWED_DAYS = Object.freeze([7, 30, 90]);
export const DEFAULT_DAYS = 30;

/**
 * Results are recomputed at most once every 10 minutes per distinct query
 * (saving prices clears the cache at once). A cold 90-day computation can
 * hold the collector's single thread for a few seconds on live data (the
 * collector runs at macOS background priority), and
 * the Lane Planner asks for the 30-day results every 5 minutes, so a short
 * cache would pay that cost on nearly every badge refresh.
 */
export const CACHE_TTL_MS = 10 * 60 * 1000;

/** A rate is trusted at this many jobs or more ("not enough data yet" below it). */
export const MIN_JOBS_FOR_RATE = 5;

/** Note shown with the chats section. */
export const CHATS_NOTE = 'Antigravity reports no per-chat usage.';
