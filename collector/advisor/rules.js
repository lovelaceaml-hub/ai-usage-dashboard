// @ts-check
/**
 * Data-driven tier classification for the advisor engine.
 *
 * Given extracted features (from features.js), assigns a tier and a
 * recommended model from the provider's model ladder. Each rule emits a
 * plain-English reason so the UI can explain the verdict in words, not codes.
 *
 * Tier semantics:
 *   T3 — Opus/Fable/Sol justified: the session genuinely needed the heaviest model.
 *   T2 — Sonnet/Standard adequate: the middle-tier model would have been fine.
 *   T1 — Haiku/Mini adequate: a lightweight model could have handled this.
 */

/**
 * @typedef {object} ClassificationResult
 * @property {string}       tier              "T1" | "T2" | "T3"
 * @property {string[]}     reasons           Plain-English reasons for the tier.
 * @property {string}       confidence        "high" | "medium" | "low"
 * @property {string}       recommendedModel  Model name from config.modelLadders.
 */

/**
 * Classify a session into a tier based on its features.
 *
 * Returns `null` for sessions with fewer than 2 turns (too little data to
 * judge — skip rather than guess).
 *
 * @param {import('./features.js').SessionFeatures} features
 * @param {any} config   Parsed config.json.
 * @param {string} provider  "claude" | "codex" | ...
 * @returns {ClassificationResult|null}
 */
export function classifySession(features, config, provider) {
  if (features.turns < 2) return null;

  const ladders = (config && config.modelLadders && config.modelLadders[provider]) || {};
  /** @type {string[]} */
  const reasons = [];

  // -------------------------------------------------------------------
  // T3 checks (heavy work — top model justified)
  // -------------------------------------------------------------------
  let isT3 = false;

  if (features.subagentCount >= 1) {
    reasons.push(`Used ${features.subagentCount} subagent${features.subagentCount > 1 ? 's' : ''} -- multi-agent work benefits from a top-tier model.`);
    isT3 = true;
  }
  if (features.turns >= 25) {
    reasons.push(`${features.turns} turns -- long, iterative session that benefits from a stronger model.`);
    isT3 = true;
  }
  if (features.filesEdited >= 8) {
    reasons.push(`Edited ${features.filesEdited} files -- wide-reaching changes that benefit from a top-tier model.`);
    isT3 = true;
  }
  if (features.heavyKeywords && features.outputTokens >= 20000) {
    reasons.push(`Heavy-intent prompt with ${formatTokens(features.outputTokens)} output tokens -- substantial generative work.`);
    isT3 = true;
  }

  if (isT3) {
    return {
      tier: 'T3',
      reasons,
      confidence: 'high',
      recommendedModel: ladders.T3 || 'opus',
    };
  }

  // -------------------------------------------------------------------
  // T1 checks (light work — cheapest model adequate)
  // -------------------------------------------------------------------
  const isSimple =
    features.turns <= 5 &&
    features.filesEdited <= 2 &&
    features.subagentCount === 0 &&
    features.outputTokens <= 5000;

  const isLightPrompt =
    features.lightKeywords && features.turns <= 8;

  if (isSimple || isLightPrompt) {
    if (isSimple) {
      reasons.push(`Short session (${features.turns} turns, ${features.filesEdited} file${features.filesEdited !== 1 ? 's' : ''} edited, ${formatTokens(features.outputTokens)} output) -- a lightweight model would handle this.`);
    }
    if (isLightPrompt) {
      reasons.push(`Light-intent prompt (${features.turns} turns) -- a quick task a lightweight model handles well.`);
    }
    return {
      tier: 'T1',
      reasons,
      confidence: isSimple && isLightPrompt ? 'high' : 'medium',
      recommendedModel: ladders.T1 || 'haiku',
    };
  }

  // -------------------------------------------------------------------
  // T2 — everything else (middle-tier adequate)
  // -------------------------------------------------------------------
  reasons.push(`Mid-range session (${features.turns} turns, ${features.filesEdited} file${features.filesEdited !== 1 ? 's' : ''} edited, ${formatTokens(features.outputTokens)} output) -- a standard model is adequate.`);
  return {
    tier: 'T2',
    reasons,
    confidence: 'medium',
    recommendedModel: ladders.T2 || 'sonnet',
  };
}

/**
 * Compact token count for reason text: 349000 -> "349k", 1700000 -> "1.7M", 800 -> "800".
 * @param {number} n
 * @returns {string}
 */
function formatTokens(n) {
  if (n == null || Number.isNaN(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}
