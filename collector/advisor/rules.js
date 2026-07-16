// @ts-check
/**
 * collector/advisor/rules.js
 *
 * Data-driven tier classification for the model advisor. Each rule is a
 * predicate + plain-English reason string evaluated first-match.
 *
 * Tiers:
 *   T3 — Opus/Fable/Sol justified: the task genuinely needed a top-tier model.
 *   T2 — Sonnet/Standard adequate: a mid-tier model would have handled it.
 *   T1 — Haiku/Mini adequate: a lightweight model would have been fine.
 *
 * The tier maps to a "recommended model" via config.modelLadders[provider].
 */

import { modelWeight } from './features.js';

/**
 * @typedef {Object} ClassificationResult
 * @property {string} tier           "T1" | "T2" | "T3"
 * @property {string[]} reasons      Plain-English reasons for the classification.
 * @property {string} confidence     "high" | "medium" | "low"
 * @property {string} recommendedModel  The model name from the ladder.
 * @property {number} recommendedWeight  Weight of the recommended model.
 * @property {boolean} rightSized    True when the actual model matches or is cheaper than recommended.
 */

/**
 * Classify a session's features into a tier.
 *
 * @param {import('./features.js').SessionFeatures} f  Extracted features.
 * @param {any} config  Parsed config.json (for modelLadders + modelWeights).
 * @param {string} provider  "claude" | "codex" | "gemini"
 * @returns {ClassificationResult|null}  null when the session is too short to classify.
 */
export function classifySession(f, config, provider) {
  // Sessions with fewer than 2 turns are too short to classify meaningfully.
  if (f.turns < 2) return null;

  const ladder = (config.modelLadders && config.modelLadders[provider]) || {};
  let tier = 'T2'; // default: mid-tier
  /** @type {string[]} */
  const reasons = [];
  let confidence = 'high';

  // --- T3: top-tier justified (first-match within T3 rules) ---
  if (f.subagentCount >= 1) {
    tier = 'T3';
    reasons.push(`Used ${f.subagentCount} subagent${f.subagentCount > 1 ? 's' : ''} — only a top-tier model can delegate to subagents effectively.`);
  } else if (f.turns >= 25) {
    tier = 'T3';
    reasons.push(`${f.turns} turns — a long, complex session that benefits from a top-tier model's sustained reasoning.`);
  } else if (f.filesEdited >= 8) {
    tier = 'T3';
    reasons.push(`Edited ${f.filesEdited} files — a large-scope change that needs a top-tier model to keep context straight.`);
  } else if (f.heavyKeywords && f.output >= 20000) {
    tier = 'T3';
    reasons.push('Heavy-workload prompt (architecture, refactor, or similar) with substantial output — justified a top-tier model.');
  }

  // --- T1: lightweight adequate (only if T3 didn't match) ---
  if (tier !== 'T3') {
    if (f.turns <= 5 && f.filesEdited <= 2 && f.subagentCount === 0 && f.output <= 5000) {
      tier = 'T1';
      reasons.push('Short session (5 or fewer turns), small scope (2 or fewer files), low output — a lightweight model would have handled this fine.');
    } else if (f.lightKeywords && f.turns <= 8) {
      tier = 'T1';
      reasons.push('Light-workload prompt (typo, rename, format, or similar) with a short session — a lightweight model was all this needed.');
    }
  }

  // If no specific rule fired, it's T2 (the catch-all).
  if (tier === 'T2' && reasons.length === 0) {
    reasons.push('Moderate session — not lightweight enough for a cheap model, but did not need top-tier either.');
  }

  // Confidence heuristics.
  if (f.turns < 3) {
    confidence = 'low';
  } else if (tier === 'T2' && !f.heavyKeywords && !f.lightKeywords) {
    // No keyword signal to confirm — less sure about the mid-tier call.
    confidence = 'medium';
  }

  // An incomplete record (no captured prompt / tools / files) means we are judging
  // on partial data — force low confidence and say so, plainly.
  if (f.incomplete) {
    confidence = 'low';
    reasons.push(
      "This session's details (first prompt, tools used, files edited) weren't fully recorded, so this is a rough estimate."
    );
  }

  const recommendedModel = ladder[tier] || '';
  const recommendedWeight = modelWeight(config, provider, recommendedModel);

  // Is the actual model already right-sized or cheaper?
  const actualTierIndex = tier === 'T1' ? 1 : tier === 'T2' ? 2 : 3;
  const actualModelTier = tierOfModel(f.actualModel, ladder);
  const actualTierIdx = actualModelTier === 'T1' ? 1 : actualModelTier === 'T2' ? 2 : 3;
  const rightSized = actualTierIdx <= actualTierIndex;

  return {
    tier,
    reasons,
    confidence,
    recommendedModel,
    recommendedWeight,
    rightSized,
  };
}

/**
 * Figure out which tier a model belongs to by checking each ladder rung.
 * @param {string} model
 * @param {Record<string, string>} ladder  e.g. { T1: "haiku", T2: "sonnet", T3: "opus" }
 * @returns {string} "T1" | "T2" | "T3"
 */
function tierOfModel(model, ladder) {
  const lower = (model || '').toLowerCase();
  for (const [tier, name] of Object.entries(ladder)) {
    if (lower.includes((name || '').toLowerCase())) return tier;
  }
  // Unknown model defaults to T2 (middle).
  return 'T2';
}
