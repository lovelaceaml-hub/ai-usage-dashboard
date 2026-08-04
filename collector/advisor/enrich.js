// @ts-check
/**
 * collector/advisor/enrich.js
 *
 * One-time back-enrichment of session features (tool_calls, files_edited,
 * subagent_count, first_prompt) for transcripts that were ingested BEFORE the
 * enrichment pathway existed — those lines sit behind the event cursor, so the
 * incremental collectEvents path will never see them again.
 *
 * Guarded by a meta key so it runs exactly once. It ZEROES the enrichment columns
 * and side tables first, then does a full authoritative scan of every still-existing
 * Claude transcript. Zero-then-scan makes it idempotent regardless of whatever the
 * incremental path did on the same startup — no double counting of tool_calls.
 *
 * It reads full files WITHOUT touching the event cursors, so subsequent incremental
 * rounds (cursor already at EOF) only ever see genuinely new lines.
 */

import os from 'node:os';
import path from 'node:path';
import { readNewLines, makeLoopYielder } from '../lib/jsonl-cursor.js';
import {
  enumerateClaudeFiles,
  accumulateEnrichment,
  serializeMeta,
} from '../providers/claude.js';
import { applyEnrichment, getMeta, setMeta } from '../lib/db.js';

// v2: scheduled-task wrappers now render as "Scheduled task: <name>" titles.
const GUARD_KEY = 'enrich_reenrich_v2';

/**
 * Back-enrich existing Claude sessions once.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} ctx  Provider ctx ({ config, log, secrets }).
 * @returns {Promise<{ran:boolean, sessions?:number}>}
 */
export async function reenrichClaudeSessions(db, ctx) {
  if (getMeta(db, GUARD_KEY)) return { ran: false };

  const log = ctx?.log || (() => {});
  const claudeDir = ctx?.config?.claudeDir ?? path.join(os.homedir(), '.claude');
  const projectsDir = path.join(claudeDir, 'projects');

  /** @type {Record<string, any>} */
  const meta = {};
  let scanned = 0;
  const maybeYield = makeLoopYielder(25);

  try {
    const files = await enumerateClaudeFiles(projectsDir);
    for (const file of files) {
      await maybeYield();
      let result;
      try {
        result = readNewLines(file.path, null); // full read, cursor untouched
      } catch {
        continue;
      }
      for (const { text } of result.lines || []) {
        await maybeYield();
        let obj;
        try {
          obj = JSON.parse(text);
        } catch {
          continue;
        }
        const sessionId = file.isSubagent
          ? file.parentSessionId
          : obj.sessionId || path.basename(file.path, '.jsonl');
        accumulateEnrichment(meta, obj, {
          sessionId,
          isSubagent: file.isSubagent,
          agentId: file.isSubagent ? path.basename(file.path) : null,
        });
      }
      scanned++;
    }

    // Authoritative reset, then apply the full scan. Wrapped so a partial failure
    // leaves the DB consistent and never sets the guard (it retries next startup).
    resetEnrichmentColumns(db);
    applyEnrichment(db, serializeMeta(meta));
    setMeta(db, GUARD_KEY, new Date().toISOString());
  } catch (err) {
    log('warn', `reenrich: failed (will retry next startup): ${(err && err.message) || err}`);
    return { ran: false };
  }

  log('info', `reenrich: back-enriched ${Object.keys(meta).length} sessions from ${scanned} transcripts`);
  return { ran: true, sessions: Object.keys(meta).length };
}

/**
 * Zero the enrichment columns and clear the DISTINCT side tables so the full scan
 * can recompute them authoritatively. subagent_count is reset too because its old
 * semantics (a per-event count) are being replaced by distinct-transcript counts.
 * @param {import('node:sqlite').DatabaseSync} db
 */
function resetEnrichmentColumns(db) {
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM session_files');
    db.exec('DELETE FROM session_subagents');
    db.exec(
      'UPDATE sessions SET tool_calls = 0, files_edited = 0, subagent_count = 0, first_prompt = NULL'
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
