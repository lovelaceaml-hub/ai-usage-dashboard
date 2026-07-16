// @ts-check
/**
 * Model-weight resolution, shared by the rollup pass (daily/hourly weighted
 * columns) and the advisor engine (per-session weighted usage and savings).
 * One module so the two can never disagree about what "weighted" means.
 *
 * Weighting heuristic (documented once here):
 *   weighted = (input + output*4 + cache_creation) * modelWeight
 * Rationale: output tokens dominate real cost/limit pressure, so they are weighted 4x.
 * cache_read is EXCLUDED — reading from cache is nearly free and would swamp the signal.
 * cache_creation is included (writing the cache is billed near input rates).
 * modelWeight scales heavy models (opus/fable ~5x) vs light ones (haiku ~0.25x).
 */

/**
 * Resolve a model's weight from config by case-insensitive substring match.
 * e.g. model "claude-fable-5" matches key "fable"; "gpt-5.6-sol" matches no key
 * ("mini" absent) so falls back to the provider `default`.
 * @param {any} config Parsed config.json.
 * @param {string} provider
 * @param {string} model
 * @returns {number}
 */
export function modelWeight(config, provider, model) {
  const weights = (config && config.modelWeights && config.modelWeights[provider]) || {};
  const dflt = weights.default != null ? Number(weights.default) : 1.0;
  if (!model) return dflt;
  const lower = String(model).toLowerCase();
  for (const key of Object.keys(weights)) {
    if (key === 'default' || key === 'comment') continue;
    if (lower.includes(key.toLowerCase())) return Number(weights[key]);
  }
  return dflt;
}

/**
 * The weighted-token formula for one model's totals. Mirrors the expression the
 * rollup pass inlines per group (same rounding), so advisor numbers line up with
 * daily_rollups/hourly_rollups exactly.
 * @param {{input?:number, output?:number, cacheCreation?:number}} totals
 * @param {number} weight From modelWeight().
 * @returns {number}
 */
export function weightedTokens(totals, weight) {
  const input = Number(totals.input) || 0;
  const output = Number(totals.output) || 0;
  const cacheCreation = Number(totals.cacheCreation) || 0;
  return Math.round((input + output * 4 + cacheCreation) * weight);
}
