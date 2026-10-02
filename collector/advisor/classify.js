// @ts-check
/**
 * collector/advisor/classify.js
 *
 * Orchestrator: finds sessions that haven't been classified yet, extracts
 * features, applies rules, and writes advisor_sessions rows. Designed to
 * be called after every event-ingest round and once on daemon startup.
 *
 * Rules version: when the stored marker (meta key ADVISOR_RULES_KEY) differs
 * from ADVISOR_RULES_VERSION, the first call re-classifies EVERY session with
 * INSERT OR REPLACE and regenerates every stored weekly report, then records
 * the new version. Nothing is deleted. This is how rows written under older
 * rules (which recommended Sonnet or Haiku) are replaced after the 2026-10-01
 * Opus-only ruling.
 */

import { extractFeatures, loadSessionEfforts } from './features.js';
import { classifySession, weightedIfAdvised } from './rules.js';
import { generateWeeklyReport } from './weekly-report.js';
import { getMeta, setMeta } from '../lib/db.js';

/** meta key holding the rules version the stored advisor rows were written under. */
export const ADVISOR_RULES_KEY = 'advisor_rules_version';

/** Bump to re-classify every stored session and weekly report on the next start. */
export const ADVISOR_RULES_VERSION = 'opus-only-2026-10-02';

/** Set when the migration threw during this process's life; not retried until restart. */
let migrationFailedThisStart = false;

/** Test hook: forget an in-memory migration failure (as a collector restart would). */
export function resetMigrationStateForTests() {
  migrationFailedThisStart = false;
}

/**
 * Classify sessions and write advisor_sessions rows (INSERT OR REPLACE, so a
 * re-classification with fresh features overwrites the old verdict).
 *
 * Modes:
 *  - Rules-version change (any call): re-classify all sessions and regenerate
 *    stored weekly reports once, then record the version.
 *  - Default (no sessionIds): classify every session with no advisor_sessions row.
 *  - Targeted (opts.sessionIds): re-classify exactly those sessions.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config  Parsed config.json.
 * @param {{sessionIds?: Iterable<string>, log?: (level:string, msg:string) => void}} [opts]
 * @returns {{ classified: number, skipped: number, migrated?: boolean, weeklyRegenerated?: number }}
 */
export function classifyNewSessions(db, config, opts = {}) {
  if (!migrationFailedThisStart && getMeta(db, ADVISOR_RULES_KEY) !== ADVISOR_RULES_VERSION) {
    try {
      return migrateAdvisorRules(db, config);
    } catch (err) {
      // Try once per collector start: remember the failure in memory so every
      // ingest round does not repeat a multi-second migration, log it, and fall
      // through to ordinary classification. The read path still filters any
      // leftover smaller-Claude advice; the next start tries again.
      migrationFailedThisStart = true;
      const log = opts.log || ((level, msg) => console.error(`[${level}] ${msg}`));
      log('warn', `advisor rules migration failed (will retry on next collector start): ${(err && /** @type {any} */ (err).message) || err}`);
    }
  }

  let rows;
  if (opts.sessionIds) {
    const ids = [...opts.sessionIds].filter(Boolean);
    if (!ids.length) return { classified: 0, skipped: 0 };
    rows = [];
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const placeholders = part.map(() => '?').join(', ');
      rows.push(...db.prepare(`SELECT * FROM sessions WHERE session_id IN (${placeholders})`).all(...part));
    }
  } else {
    rows = db.prepare(
      `SELECT s.* FROM sessions s
         LEFT JOIN advisor_sessions a ON s.session_id = a.session_id
        WHERE a.session_id IS NULL`
    ).all();
  }
  return writeClassifications(db, config, rows);
}

/**
 * One-time re-classification of every session plus regeneration of every stored
 * weekly report under the current rules. Never deletes rows.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @returns {{ classified: number, skipped: number, migrated: boolean, weeklyRegenerated: number }}
 */
export function migrateAdvisorRules(db, config) {
  const rows = db.prepare('SELECT * FROM sessions').all();
  const { classified, skipped } = writeClassifications(db, config, rows);

  let weeklyRegenerated = 0;
  const weeks = db.prepare('SELECT week_start, report_json FROM advisor_weekly ORDER BY week_start').all();
  for (const w of weeks) {
    let topTimeFrames = [];
    try {
      const old = JSON.parse(String(w.report_json || '{}'));
      if (Array.isArray(old.topTimeFrames)) topTimeFrames = old.topTimeFrames;
    } catch { /* keep empty */ }
    generateWeeklyReport(db, config, { weekStart: String(w.week_start), topTimeFrames });
    weeklyRegenerated++;
  }

  setMeta(db, ADVISOR_RULES_KEY, ADVISOR_RULES_VERSION);
  return { classified, skipped, migrated: true, weeklyRegenerated };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @param {Array<Record<string, any>>} rows  sessions-table rows.
 * @returns {{ classified: number, skipped: number }}
 */
function writeClassifications(db, config, rows) {
  if (!rows.length) return { classified: 0, skipped: 0 };

  const efforts = loadSessionEfforts(db, rows.map((r) => String(r.session_id)));
  const upsert = db.prepare(
    `INSERT OR REPLACE INTO advisor_sessions
       (session_id, actual_model, adequate_tier, recommended_model, confidence,
        weighted_used, weighted_if_adequate, reasons_json, classified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let classified = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    for (const session of rows) {
      const provider = session.provider || '';
      const features = extractFeatures(
        { ...session, dominant_effort: efforts.get(String(session.session_id)) || null },
        config
      );
      const result = classifySession(features, config, provider);

      if (!result) {
        skipped++;
        continue;
      }

      upsert.run(
        session.session_id,
        features.actualModel,
        result.tier,
        result.recommendation,
        result.confidence,
        features.weightedUsed,
        weightedIfAdvised(features, result, config, provider),
        JSON.stringify(result.reasons),
        now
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
