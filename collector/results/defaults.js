// @ts-check
/**
 * collector/results/defaults.js
 *
 * Constants for the Results tab data (GET /api/results, PUT /api/results/prices).
 * See docs/PLAN-2026-10-RESULTS-TAB.md, "Settled interfaces".
 */

/** The orchestrator usage log: one row per helper dispatch. Read only. */
export const LEDGER_PATH = '/Users/anthony/Projects/docs/orchestrator-ledger.csv';

/** The docs mirror manifest whose `neverProjects` list names work projects. Read only. */
export const MANIFEST_PATH = '/Users/anthony/Projects/docs/docs-mirror-manifest.json';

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

/** Results are recomputed at most once a minute per distinct query. */
export const CACHE_TTL_MS = 60 * 1000;

/** A rate is trusted at this many jobs or more ("not enough data yet" below it). */
export const MIN_JOBS_FOR_RATE = 5;

/** The label every work project is shown under. */
export const HIDDEN_PROJECT_LABEL = 'Work project (hidden)';

/**
 * The same fallback list weekly_report.py carries (FALLBACK_NEVER_PROJECTS),
 * unioned with the manifest's neverProjects at read time.
 */
export const FALLBACK_NEVER_PROJECTS = Object.freeze([
  'OptimuMedicine',
  'NEW OPTIMUMEDICINE',
  'Finances',
  'Family budget',
  'Operations Meeting',
]);

/** weekly_report.py CONFIDENTIAL_SUBSTRINGS: any project containing one is hidden. */
export const CONFIDENTIAL_SUBSTRINGS = Object.freeze([
  'optum',
  'optimu',
  'medic',
  'patient',
  'phi',
  'billing',
  'claim',
  'financ',
  'budget',
]);

/** Note shown with the chats section. */
export const CHATS_NOTE = 'Antigravity reports no per-chat usage.';
