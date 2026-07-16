// @ts-check
/**
 * collector/advisor/classify.js
 *
 * Orchestrator: finds sessions that haven't been classified yet, extracts
 * features, applies rules, and writes advisor_sessions rows. Designed to
 * be called after every event-ingest round and once on daemon startup.
 */

import { extractFeatures, modelWeight } from './features.js';
import { classifySession } from './rules.js';

/**
 * Classify sessions and write advisor_sessions rows (INSERT OR REPLACE, so a
 * re-classification with fresh features overwrites the old verdict).
 *
 * Two modes:
 *  - Default (no sessionIds): classify every session with no advisor_sessions row.
 *    Used on startup to catch up.
 *  - Targeted (opts.sessionIds): re-classify exactly those sessions, whether or not
 *    they were classified before. Used after every ingest round so a session that
 *    grew (more turns, files, subagents) gets a fresh verdict instead of being frozen
 *    at its first-seen classification.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config  Parsed config.json.
 * @param {{sessionIds?: Iterable<string>}} [opts]
 * @returns {{ classified: number, skipped: number }}
 */
export function classifyNewSessions(db, config, opts = {}) {
  let rows;
  if (opts.sessionIds) {
    const ids = [...opts.sessionIds].filter(Boolean);
    if (!ids.length) return { classified: 0, skipped: 0 };
    const placeholders = ids.map(() => '?').join(', ');
    rows = db.prepare(`SELECT * FROM sessions WHERE session_id IN (${placeholders})`).all(...ids);
  } else {
    rows = db.prepare(
      `SELECT s.* FROM sessions s
         LEFT JOIN advisor_sessions a ON s.session_id = a.session_id
        WHERE a.session_id IS NULL`
    ).all();
  }
  const unclassified = rows;

  if (!unclassified.length) return { classified: 0, skipped: 0 };

  const upsert = db.prepare(
    `INSERT OR REPLACE INTO advisor_sessions
       (session_id, actual_model, adequate_tier, recommended_model, confidence,
        weighted_used, weighted_if_adequate, reasons_json, classified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let classified = 0;
  let skipped = 0;

  db.exec('BEGIN');
  try {
    for (const session of unclassified) {
      const provider = session.provider || '';
      const features = extractFeatures(session, config);
      const result = classifySession(features, config, provider);

      if (!result) {
        skipped++;
        continue;
      }

      const weightedUsed = features.weightedUsed;
      const weightedIfAdequate = Math.round(
        (features.input + features.output * 4 + features.cacheCreation) *
        result.recommendedWeight
      );

      upsert.run(
        session.session_id,
        features.actualModel,
        result.tier,
        result.recommendedModel,
        result.confidence,
        weightedUsed,
        weightedIfAdequate,
        JSON.stringify(result.reasons),
        new Date().toISOString()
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
