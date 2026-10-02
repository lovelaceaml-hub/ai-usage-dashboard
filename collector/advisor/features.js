// @ts-check
/**
 * collector/advisor/features.js
 *
 * Extracts a flat feature vector from a `sessions` table row so the rules
 * engine can classify it without touching the database or config directly.
 * Pure function, no side effects.
 */

/**
 * Keywords that signal a heavy workload, the kind of task where Opus 5.5 at a
 * high effort earns its weight.
 */
const HEAVY_KEYWORDS = [
  'plan', 'architecture', 'refactor', 'migrate', 'rewrite', 'redesign',
  'debug complex', 'implement', 'build from scratch', 'create', 'design system',
  'multi-file', 'large-scale', 'full rewrite', 'overhaul',
];

/**
 * Keywords that signal a light, mechanical workload (the routing table's
 * mechanical rows).
 */
const LIGHT_KEYWORDS = [
  'typo', 'rename', 'tweak', 'summarize', 'format', 'comment', 'lint',
  'import', 'version', 'fix spelling', 'add a comment', 'update wording',
  'one-liner', 'quick fix', 'simple change',
];

/**
 * Keywords that signal exploration: finding and reading, not changing.
 */
const EXPLORE_KEYWORDS = [
  'find ', 'search', 'explore', 'look up', 'look for', 'where is', 'where are',
  'which file', 'list the', 'list all', 'inventory', 'investigate', 'locate',
  'what does', 'how does',
];

/**
 * Keywords that signal a bounded implementation job.
 */
const IMPLEMENT_KEYWORDS = [
  'implement', 'build ', 'add a ', 'add an ', 'add the ', 'create', 'wire up',
  'write a script', 'write a function', 'fix the bug', 'fix a bug',
];

/**
 * Keywords that signal judgment work the routing table keeps on Opus 5.5
 * (planning, review, design, adjudication). A session with any of these never
 * gets right-tool advice.
 */
const JUDGMENT_KEYWORDS = [
  'plan', 'review', 'architecture', 'design', 'decide', 'decision', 'interview',
  'grill', 'adjudicate', 'critique', 'attack', 'audit', 'strategy',
];

/**
 * Resolve a model's weight from config by case-insensitive substring match.
 * Mirrors the logic in rollups.js exactly.
 * @param {any} config  Parsed config.json.
 * @param {string} provider
 * @param {string} model
 * @returns {number}
 */
function modelWeight(config, provider, model) {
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
 * @typedef {Object} SessionFeatures
 * @property {number} turns
 * @property {number} output         Total output tokens.
 * @property {number} input          Total input tokens.
 * @property {number} cacheCreation  Total cache creation tokens.
 * @property {number} toolCalls
 * @property {number} filesEdited
 * @property {number} subagentCount
 * @property {number} durationMin    Session duration in minutes (0 if timestamps missing).
 * @property {number} weightedUsed   Weighted tokens at the actual model's weight.
 * @property {string} actualModel    The model that did most of the output work.
 * @property {number} actualWeight   Weight of the actual model.
 * @property {boolean} heavyKeywords  First prompt matches heavy-workload keywords.
 * @property {boolean} lightKeywords  First prompt matches light-workload keywords.
 * @property {string|null} firstPrompt  The session's first prompt (may be null).
 * @property {boolean} exploreKeywords   First prompt reads like exploration.
 * @property {boolean} implementKeywords First prompt reads like a bounded implementation job.
 * @property {boolean} judgmentKeywords  First prompt reads like planning, review or design.
 * @property {string|null} effort    The effort most of the session's turns ran at
 *   (from turn_metrics), or null when it was not recorded.
 * @property {boolean} incomplete    Record is missing enrichment we would expect
 *   (a Claude session with no captured first prompt); classify at low confidence.
 */

/**
 * Extract features from a sessions-table row.
 *
 * @param {Record<string, any>} session  A row from the `sessions` table.
 * @param {any} config  Parsed config.json.
 * @returns {SessionFeatures}
 */
export function extractFeatures(session, config) {
  const provider = session.provider || '';

  // Parse models_json: {model: outputTokens}
  let models = {};
  try {
    models = JSON.parse(session.models_json || '{}');
  } catch {
    // malformed: treat as empty
  }

  // The "actual model" = the one that produced the most output tokens.
  let actualModel = '';
  let maxOutput = -1;
  for (const [m, out] of Object.entries(models)) {
    const n = Number(out) || 0;
    if (n > maxOutput) {
      maxOutput = n;
      actualModel = m;
    }
  }
  if (!actualModel && session.model) {
    actualModel = session.model;
  }

  const actualWeight = modelWeight(config, provider, actualModel);

  // Duration in minutes.
  let durationMin = 0;
  if (session.started_at && session.ended_at) {
    const start = new Date(session.started_at).getTime();
    const end = new Date(session.ended_at).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      durationMin = Math.round((end - start) / 60000);
    }
  }

  const input = Number(session.input) || 0;
  const output = Number(session.output) || 0;
  const cacheCreation = Number(session.cache_creation) || 0;

  // Weighted tokens at the actual model's weight (same formula as rollups.js).
  const weightedUsed = Math.round((input + output * 4 + cacheCreation) * actualWeight);

  // Keyword scan on first prompt.
  const firstPrompt = session.first_prompt || null;
  const promptLower = (firstPrompt || '').toLowerCase();
  const heavyKeywords = HEAVY_KEYWORDS.some((kw) => promptLower.includes(kw));
  const lightKeywords = LIGHT_KEYWORDS.some((kw) => promptLower.includes(kw));
  const exploreKeywords = EXPLORE_KEYWORDS.some((kw) => promptLower.includes(kw));
  const implementKeywords = IMPLEMENT_KEYWORDS.some((kw) => promptLower.includes(kw));
  const judgmentKeywords = JUDGMENT_KEYWORDS.some((kw) => promptLower.includes(kw));
  const effort = typeof session.dominant_effort === 'string' && session.dominant_effort.trim()
    ? session.dominant_effort.trim().toLowerCase()
    : null;

  const toolCalls = Number(session.tool_calls) || 0;
  const filesEdited = Number(session.files_edited) || 0;
  const subagentCount = Number(session.subagent_count) || 0;

  // "Incomplete" = we have NO enrichment signal for this session (no captured prompt,
  // tools, files, or subagents), so we're judging on token/turn counts alone. This
  // catches Claude records that predate enrichment AND Codex sessions (which carry no
  // enrichment by design). We still classify, just at low confidence, and we say so.
  const incomplete = !firstPrompt && toolCalls === 0 && filesEdited === 0 && subagentCount === 0;

  return {
    turns: Number(session.turns) || 0,
    output,
    input,
    cacheCreation,
    toolCalls,
    filesEdited,
    subagentCount,
    durationMin,
    weightedUsed,
    actualModel,
    actualWeight,
    heavyKeywords,
    lightKeywords,
    exploreKeywords,
    implementKeywords,
    judgmentKeywords,
    effort,
    firstPrompt,
    incomplete,
  };
}

/**
 * The effort each session's turns mostly ran at, from turn_metrics. Sessions
 * with no recorded effort are absent from the map (never guessed).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} sessionIds
 * @returns {Map<string, string>}
 */
export function loadSessionEfforts(db, sessionIds) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const ids = [...new Set(sessionIds.filter(Boolean))];
  const CHUNK = 500;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const placeholders = part.map(() => '?').join(', ');
    let rows = [];
    try {
      rows = db.prepare(
        `SELECT session_id, effort, COUNT(*) AS n
           FROM turn_metrics
          WHERE session_id IN (${placeholders}) AND effort IS NOT NULL AND effort != ''
          GROUP BY session_id, effort`
      ).all(...part);
    } catch {
      return out; // turn_metrics missing: effort simply not recorded
    }
    /** @type {Map<string, {effort:string, n:number}>} */
    const best = new Map();
    for (const r of rows) {
      const sid = String(r.session_id);
      const n = Number(r.n) || 0;
      const cur = best.get(sid);
      if (!cur || n > cur.n) best.set(sid, { effort: String(r.effort), n });
    }
    for (const [sid, v] of best) out.set(sid, v.effort);
  }
  return out;
}

export { modelWeight };
