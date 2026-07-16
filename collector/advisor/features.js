// @ts-check
/**
 * Feature extraction for the advisor engine.
 *
 * Reads a `sessions` table row and derives the numeric + categorical features
 * that the tier classifier (rules.js) consumes. Pure function, no side-effects,
 * no database access.
 */

/**
 * Keywords that signal a session was likely heavy (multi-file, architectural,
 * or long-running work). Matched as whole-word prefixes against the first
 * prompt's opening tokens. Case-insensitive.
 * @type {ReadonlyArray<string>}
 */
const HEAVY_KEYWORDS = [
  'plan', 'architecture', 'refactor', 'migrate', 'rewrite',
  'redesign', 'debug', 'implement', 'build', 'create',
];

/**
 * Keywords that signal a session was likely light (trivial edits, formatting,
 * quick lookups). Same matching rules as HEAVY_KEYWORDS.
 * @type {ReadonlyArray<string>}
 */
const LIGHT_KEYWORDS = [
  'typo', 'rename', 'tweak', 'summarize', 'format',
  'comment', 'lint', 'import', 'version',
];

/**
 * @typedef {object} SessionFeatures
 * @property {number}  turns           Number of assistant turns (non-subagent).
 * @property {number}  outputTokens    Total output tokens from the session.
 * @property {number}  toolCalls       Number of tool calls recorded.
 * @property {number}  filesEdited     Distinct files edited.
 * @property {number}  subagentCount   Number of subagent events.
 * @property {number}  durationMin     Duration in minutes (ended_at - started_at).
 * @property {number}  weightedTokens  Weighted token total across all models used.
 * @property {boolean} heavyKeywords   First prompt matches a heavy keyword.
 * @property {boolean} lightKeywords   First prompt matches a light keyword.
 * @property {number}  input           Raw input token count.
 * @property {number}  cacheCreation   Raw cache_creation token count.
 * @property {Object<string, number>}  models  Parsed models_json ({model: outputTokens}).
 */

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
 * Check whether any keyword from `list` appears as a whole-word prefix in the
 * first prompt text. Case-insensitive, tolerant of nullish input.
 * @param {string|null|undefined} firstPrompt
 * @param {ReadonlyArray<string>} list
 * @returns {boolean}
 */
function matchesKeywords(firstPrompt, list) {
  if (!firstPrompt) return false;
  const lower = String(firstPrompt).toLowerCase();
  // Tokenise on whitespace + common punctuation, check the first ~30 tokens.
  const tokens = lower.split(/[\s,;:!?()"'`]+/).filter(Boolean).slice(0, 30);
  for (const kw of list) {
    const kwLower = kw.toLowerCase();
    for (const t of tokens) {
      if (t === kwLower || t.startsWith(kwLower)) return true;
    }
  }
  return false;
}

/**
 * Parse the `models_json` column (a JSON string mapping model names to output
 * token counts) into a plain object. Tolerant of nullish / malformed input.
 * @param {string|null|undefined} modelsJson
 * @returns {Object<string, number>}
 */
function parseModelsJson(modelsJson) {
  if (!modelsJson) return {};
  try {
    const parsed = JSON.parse(modelsJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // malformed — return empty
  }
  return {};
}

/**
 * Extract features from a sessions-table row.
 * @param {Record<string, any>} session  A row from `sessions` (snake_case columns).
 * @param {any} config  Parsed config.json.
 * @returns {SessionFeatures}
 */
export function extractFeatures(session, config) {
  const provider = session.provider || '';
  const models = parseModelsJson(session.models_json);

  // Weighted tokens: sum (input + output*4 + cache_creation) * modelWeight for
  // each model's share. We apportion input/cache_creation proportionally by
  // each model's output fraction (the same way the rest of the system handles
  // multi-model sessions — output dominates, so this is a reasonable split).
  const totalOutput = Number(session.output) || 0;
  const totalInput = Number(session.input) || 0;
  const totalCacheCreation = Number(session.cache_creation) || 0;

  let weightedTokens = 0;
  const modelEntries = Object.entries(models);
  if (modelEntries.length > 0 && totalOutput > 0) {
    for (const [model, out] of modelEntries) {
      const modelOut = Number(out) || 0;
      const fraction = modelOut / totalOutput;
      const mInput = Math.round(totalInput * fraction);
      const mCC = Math.round(totalCacheCreation * fraction);
      const w = modelWeight(config, provider, model);
      weightedTokens += Math.round((mInput + modelOut * 4 + mCC) * w);
    }
  } else if (modelEntries.length === 1) {
    // Single model, possibly zero output — still compute weight.
    const [model] = modelEntries[0];
    const w = modelWeight(config, provider, model);
    weightedTokens = Math.round((totalInput + totalOutput * 4 + totalCacheCreation) * w);
  }

  // Duration in minutes.
  let durationMin = 0;
  if (session.started_at && session.ended_at) {
    const start = new Date(session.started_at).getTime();
    const end = new Date(session.ended_at).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      durationMin = (end - start) / 60000;
    }
  }

  return {
    turns: Number(session.turns) || 0,
    outputTokens: totalOutput,
    toolCalls: Number(session.tool_calls) || 0,
    filesEdited: Number(session.files_edited) || 0,
    subagentCount: Number(session.subagent_count) || 0,
    durationMin,
    weightedTokens,
    heavyKeywords: matchesKeywords(session.first_prompt, HEAVY_KEYWORDS),
    lightKeywords: matchesKeywords(session.first_prompt, LIGHT_KEYWORDS),
    input: totalInput,
    cacheCreation: totalCacheCreation,
    models,
  };
}
