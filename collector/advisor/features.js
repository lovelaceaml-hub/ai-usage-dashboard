// @ts-check
/**
 * Per-session feature extraction for the advisor. Reads one sessions row plus
 * that session's per-model totals from usage_events (the authoritative table),
 * and computes everything rules.js judges: turns, output tokens, tool calls,
 * files edited, subagent count, duration, weighted usage, prompt signal.
 *
 * Weighted usage is computed per model from usage_events with the SAME formula
 * and rounding as the rollup pass (weighting.js), so advisor savings line up
 * with the History tab's weighted numbers.
 */

import { modelWeight, weightedTokens } from '../lib/weighting.js';
import { promptSignal } from './rules.js';

/**
 * @typedef {object} AdvisorFeatures
 * @property {string} sessionId
 * @property {string} provider
 * @property {string} project
 * @property {string|null} startedAt
 * @property {string|null} endedAt
 * @property {number} turns
 * @property {number} outputTokens
 * @property {number} toolCalls
 * @property {number} filesEdited
 * @property {number} subagentCount
 * @property {number} durationMin
 * @property {number} weightedUsed     weighted tokens across the session's models
 * @property {string} actualModel      dominant model (most output tokens)
 * @property {Object<string, number>} models  model -> output tokens
 * @property {"heavy"|"light"|null} promptSignal
 * @property {string|null} firstPrompt
 */

/**
 * Build AdvisorFeatures for one sessions-table row.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, any>} sessionRow A row from the sessions table.
 * @param {any} config Parsed config.json (model weights).
 * @returns {AdvisorFeatures}
 */
export function extractFeatures(db, sessionRow, config) {
  const provider = String(sessionRow.provider || '');

  /** @type {Object<string, number>} */
  let models = {};
  try {
    models = JSON.parse(sessionRow.models_json || '{}') || {};
  } catch {
    models = {};
  }

  // Dominant model = the one that produced the most output tokens.
  let actualModel = 'unknown';
  let bestOutput = -1;
  for (const [model, out] of Object.entries(models)) {
    if (Number(out) > bestOutput) {
      bestOutput = Number(out);
      actualModel = model;
    }
  }

  // Weighted usage, per model, straight from usage_events (same math as rollups).
  const perModel = db
    .prepare(
      `SELECT model, SUM(input) AS input, SUM(output) AS output,
              SUM(cache_creation) AS cache_creation
         FROM usage_events WHERE session_id = ? GROUP BY model`
    )
    .all(sessionRow.session_id);
  let weightedUsed = 0;
  for (const m of perModel) {
    const w = modelWeight(config, provider, m.model);
    weightedUsed += weightedTokens(
      { input: m.input, output: m.output, cacheCreation: m.cache_creation },
      w
    );
  }

  let durationMin = 0;
  if (sessionRow.started_at && sessionRow.ended_at) {
    const ms =
      new Date(sessionRow.ended_at).getTime() - new Date(sessionRow.started_at).getTime();
    if (Number.isFinite(ms) && ms > 0) durationMin = Math.round(ms / 60000);
  }

  const firstPrompt = sessionRow.first_prompt == null ? null : String(sessionRow.first_prompt);

  return {
    sessionId: String(sessionRow.session_id),
    provider,
    project: String(sessionRow.project || ''),
    startedAt: sessionRow.started_at || null,
    endedAt: sessionRow.ended_at || null,
    turns: Number(sessionRow.turns) || 0,
    outputTokens: Number(sessionRow.output) || 0,
    toolCalls: Number(sessionRow.tool_calls) || 0,
    filesEdited: Number(sessionRow.files_edited) || 0,
    subagentCount: Number(sessionRow.subagent_count) || 0,
    durationMin,
    weightedUsed,
    actualModel,
    models,
    promptSignal: promptSignal(firstPrompt),
    firstPrompt,
  };
}
