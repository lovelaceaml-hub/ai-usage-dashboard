// @ts-check
/**
 * Advisor classification pass: walks sessions, extracts features, applies the
 * tier rules, and persists verdicts to advisor_sessions. Pure heuristics over
 * local data — no API calls, fully explainable, cheap enough to re-run every
 * ingest tick.
 *
 * Re-classification: a session's row keeps growing while Anthony works (events
 * stream in), so every pass re-classifies sessions that ended within the
 * look-back window and classifies anything never seen before (which backfills
 * the whole history on the first run). Old sessions never change, so they are
 * never re-touched.
 */

import { modelWeight } from '../lib/weighting.js';
import { extractFeatures } from './features.js';
import { classifyFeatures } from './rules.js';

/** How far back (days by ended_at) sessions keep getting re-classified. */
const RECLASSIFY_DAYS = 14;

const TIER_ORDER = { T1: 1, T2: 2, T3: 3 };

/**
 * Map an actual model id to the tier it belongs to on this provider's ladder.
 * First by name: each ladder entry ("haiku"/"sonnet"/"opus", "mini"/"sol") is
 * substring-matched against the model id. Models that match nothing (e.g.
 * "claude-fable-5", "gpt-5.6-terra") fall back to a weight comparison: the
 * model's configured weight is measured against the ladder models' weights,
 * and it lands in the highest tier whose weight it reaches — fable (weight 5)
 * lands in T3 alongside opus (weight 5); terra (default 1.0) lands in T2
 * alongside "standard" (default 1.0).
 * @param {any} config
 * @param {string} provider
 * @param {string} model
 * @returns {"T1"|"T2"|"T3"}
 */
export function tierOfModel(config, provider, model) {
  const ladder = (config && config.modelLadders && config.modelLadders[provider]) || {};
  const lower = String(model || '').toLowerCase();
  for (const tier of /** @type {const} */ (['T1', 'T2', 'T3'])) {
    const name = ladder[tier];
    if (name && lower.includes(String(name).toLowerCase())) return tier;
  }
  const w = modelWeight(config, provider, model);
  const wT3 = ladder.T3 ? modelWeight(config, provider, ladder.T3) : Infinity;
  const wT2 = ladder.T2 ? modelWeight(config, provider, ladder.T2) : Infinity;
  // T3 requires strictly outweighing the T2 model: when a provider's weight
  // table doesn't distinguish its tiers (codex: sol and "standard" both fall
  // to the default weight), an unlisted model reads as mid-tier, not top.
  if (w >= wT3 && w > wT2) return 'T3';
  if (w >= wT2) return 'T2';
  return 'T1';
}

/**
 * Run one classification pass. Sessions below the rules' minimum turns are
 * skipped (and any stale verdict for them removed — a session can gain turns
 * and become classifiable, never the reverse, but a defensive delete is cheap).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config Parsed config.json.
 * @param {{now?: Date}} [opts] `now` is injectable for tests.
 * @returns {{classified:number, skipped:number}}
 */
export function classifySessions(db, config, { now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - RECLASSIFY_DAYS * 86400000).toISOString();

  const rows = db
    .prepare(
      `SELECT s.* FROM sessions s
         LEFT JOIN advisor_sessions a ON a.session_id = s.session_id
        WHERE a.session_id IS NULL OR s.ended_at >= ?`
    )
    .all(cutoff);
  if (rows.length === 0) return { classified: 0, skipped: 0 };

  const upsert = db.prepare(
    `INSERT INTO advisor_sessions
       (session_id, actual_model, adequate_tier, recommended_model, confidence,
        weighted_used, weighted_if_adequate, reasons_json, classified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         actual_model         = excluded.actual_model,
         adequate_tier        = excluded.adequate_tier,
         recommended_model    = excluded.recommended_model,
         confidence           = excluded.confidence,
         weighted_used        = excluded.weighted_used,
         weighted_if_adequate = excluded.weighted_if_adequate,
         reasons_json         = excluded.reasons_json,
         classified_at        = excluded.classified_at`
  );
  const remove = db.prepare(`DELETE FROM advisor_sessions WHERE session_id = ?`);

  let classified = 0;
  let skipped = 0;
  const classifiedAt = now.toISOString();

  db.exec('BEGIN');
  try {
    for (const row of rows) {
      const features = extractFeatures(db, row, config);
      const verdict = classifyFeatures(features);
      if (!verdict) {
        remove.run(features.sessionId);
        skipped++;
        continue;
      }

      const provider = features.provider;
      const ladder = (config && config.modelLadders && config.modelLadders[provider]) || {};
      const actualTier = tierOfModel(config, provider, features.actualModel);
      const overProvisioned = TIER_ORDER[verdict.tier] < TIER_ORDER[actualTier];

      // Savings = weighted_used x weight-ratio (plan formula). The ladder name
      // ("haiku", "mini") resolves through the same weight table as real model
      // ids, so the ratio uses the weights Anthony can tune in config.json.
      let recommendedModel = features.actualModel;
      let weightedIfAdequate = features.weightedUsed;
      if (overProvisioned && ladder[verdict.tier]) {
        recommendedModel = String(ladder[verdict.tier]);
        const wActual = modelWeight(config, provider, features.actualModel);
        const wAdequate = modelWeight(config, provider, recommendedModel);
        if (wActual > 0 && wAdequate < wActual) {
          weightedIfAdequate = Math.round((features.weightedUsed * wAdequate) / wActual);
        }
      }

      upsert.run(
        features.sessionId,
        features.actualModel,
        verdict.tier,
        recommendedModel,
        verdict.confidence,
        features.weightedUsed,
        weightedIfAdequate,
        JSON.stringify(verdict.reasons),
        classifiedAt
      );
      classified++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { classified, skipped };
}
