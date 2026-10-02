// @ts-check
/**
 * collector/advisor/rules.js
 *
 * Data-driven classification for the Advisor under Anthony's 2026-10-01
 * "Opus 5.5 only" ruling.
 *
 * Workload tiers (how much the session needed):
 *   T3: heavy. Needed Opus 5.5's full judgment; no advice.
 *   T2: moderate.
 *   T1: light.
 *
 * Advice the Advisor may give (at most one per session):
 *   - Claude, right tool: a mechanical-class job (mechanical edits, exploration,
 *     a bounded implementation) goes to the routing table's tool for that kind
 *     of job (collector/advisor/routing.js), naming the routing table as source.
 *   - Claude, lower effort: a light session run at high effort or above could
 *     have run on Opus 5.5 at a lower effort.
 *   - Codex: a light or moderate session on the top GPT-6 model could have used
 *     the routing table's implementation model (config.modelLadders.codex).
 * It never recommends a different Claude model. Any Claude model other than
 * Opus 5.5 is refused at the end, whatever config.modelLadders.claude says.
 */

import { modelWeight } from './features.js';
import {
  CLAUDE_MODEL, CLAUDE_MODEL_LABEL, ROUTING_ROWS, ROUTING_SOURCE,
  LIGHT_SESSION_EFFORT, effortRank, isSmallerClaudeName,
} from './routing.js';

/**
 * @typedef {Object} Advice
 * @property {'effort'|'tool'|'model'} kind
 * @property {string} model            Recommended model id (Opus 5.5 for effort advice).
 * @property {string} label            Human label, e.g. "Opus 5.5 at medium effort".
 * @property {string|null} effort      Recommended effort, when known.
 * @property {string|null} fromEffort  The effort the session actually ran at.
 * @property {string|null} jobKind     mechanical | exploration | implementation (tool advice).
 * @property {string|null} routingRow  The routing-table row the advice comes from.
 * @property {string|null} source      "the routing table" for tool and model advice.
 * @property {boolean} movesPool       True when the advice moves the work to another
 *   provider's pool (so the whole session's weighted use is freed from this one).
 */

/**
 * @typedef {Object} ClassificationResult
 * @property {string} tier               "T1" | "T2" | "T3"
 * @property {string[]} reasons          Plain-English reasons.
 * @property {string} confidence         "high" | "medium" | "low"
 * @property {string} recommendedModel   Model id the advice names (the actual model, or Opus 5.5, when no advice).
 * @property {number} recommendedWeight  Weight of the recommended model in its own provider.
 * @property {Advice|null} advice        The one piece of advice, or null when well matched.
 * @property {string} recommendation     Storable one-line recommendation (advisor_sessions.recommended_model).
 * @property {boolean} rightSized        True when there is no advice.
 */

/**
 * Classify a session's features.
 *
 * @param {import('./features.js').SessionFeatures} f
 * @param {any} config  Parsed config.json (modelLadders + modelWeights).
 * @param {string} provider  "claude" | "codex" | "gemini"
 * @param {{routingRows?: typeof ROUTING_ROWS}} [opts]  Test hook: alternative routing rows.
 * @returns {ClassificationResult|null}  null when the session is too short to classify.
 */
export function classifySession(f, config, provider, opts = {}) {
  const rows = opts.routingRows || ROUTING_ROWS;
  if (f.turns < 2) return null;

  const { tier, reasons } = workloadTier(f);
  let confidence = 'high';
  if (f.turns < 3) {
    confidence = 'low';
  } else if (tier === 'T2' && !f.heavyKeywords && !f.lightKeywords) {
    confidence = 'medium';
  }

  /** @type {Advice|null} */
  let advice = null;
  if (provider === 'claude') {
    advice = claudeAdvice(f, tier, reasons, rows);
  } else if (provider === 'codex') {
    advice = codexAdvice(f, tier, config, reasons);
  }

  if (f.incomplete) {
    confidence = 'low';
    reasons.push(
      "This session's details (first prompt, tools used, files edited) weren't fully recorded, so this is a rough estimate."
    );
  }

  // Last guard: advice may name Opus 5.5 or a non-Claude tool, never another
  // Claude model.
  if (advice && isSmallerClaudeName(advice.model)) advice = null;

  const recommendedModel = advice
    ? advice.model
    : (provider === 'claude' ? CLAUDE_MODEL : (f.actualModel || ''));
  const weightProvider = advice && advice.movesPool ? routingProviderFor(advice, rows) : provider;
  const recommendedWeight = modelWeight(config, weightProvider, recommendedModel);

  return {
    tier,
    reasons,
    confidence,
    recommendedModel,
    recommendedWeight,
    advice,
    recommendation: recommendationText(advice, recommendedModel),
    rightSized: !advice,
  };
}

/**
 * Weighted tokens the session would have used in ITS OWN provider's pool had
 * the advice been followed. Tool advice that moves the job to another provider
 * frees the whole session; same-pool model advice is re-weighted; effort advice
 * is not estimated (effort's effect on usage is not recorded), so on paper it
 * frees nothing.
 * @param {import('./features.js').SessionFeatures} f
 * @param {ClassificationResult} result
 * @param {any} config
 * @param {string} provider
 * @returns {number}
 */
export function weightedIfAdvised(f, result, config, provider) {
  const advice = result && result.advice;
  if (!advice || advice.kind === 'effort') return f.weightedUsed;
  if (advice.movesPool) return 0;
  const w = modelWeight(config, provider, advice.model);
  return Math.min(f.weightedUsed, Math.round((f.input + f.output * 4 + f.cacheCreation) * w));
}

/**
 * Workload tier and its reasons (first match).
 * @param {import('./features.js').SessionFeatures} f
 * @returns {{tier:string, reasons:string[]}}
 */
function workloadTier(f) {
  /** @type {string[]} */
  const reasons = [];
  if (f.subagentCount >= 1) {
    reasons.push(`Used ${f.subagentCount} subagent${f.subagentCount > 1 ? 's' : ''}, so it needed Opus 5.5 coordinating the work.`);
    return { tier: 'T3', reasons };
  }
  if (f.turns >= 25) {
    reasons.push(`${f.turns} turns: a long, complex session that needed sustained reasoning.`);
    return { tier: 'T3', reasons };
  }
  if (f.filesEdited >= 8) {
    reasons.push(`Edited ${f.filesEdited} files: a large change that needed the full context kept straight.`);
    return { tier: 'T3', reasons };
  }
  if (f.heavyKeywords && f.output >= 20000) {
    reasons.push('Heavy-workload prompt (architecture, refactor, or similar) with substantial output, so the heavy setup was justified.');
    return { tier: 'T3', reasons };
  }
  if (f.turns <= 5 && f.filesEdited <= 2 && f.output <= 5000) {
    reasons.push('Short session (5 or fewer turns), small scope (2 or fewer files), low output: a light job.');
    return { tier: 'T1', reasons };
  }
  if (f.lightKeywords && f.turns <= 8) {
    reasons.push('Light-workload prompt (typo, rename, format, or similar) with a short session: a light job.');
    return { tier: 'T1', reasons };
  }
  reasons.push('Moderate session: not a light job, but not one that needed the heaviest setup either.');
  return { tier: 'T2', reasons };
}

/** Sessions longer than this never get right-tool advice. */
export const MAX_TOOL_ADVICE_TURNS = 15;

/**
 * Which kind of mechanical-class job a session looks like, or null when it is
 * judgment work or there is not enough signal to say.
 * @param {import('./features.js').SessionFeatures} f
 * @param {string} tier
 * @returns {'mechanical'|'exploration'|'implementation'|null}
 */
export function mechanicalJobKind(f, tier) {
  if (tier === 'T3' || f.subagentCount > 0 || !f.firstPrompt) return null;
  // Judgment work, prose a person reads, and debugging stay on Opus 5.5 per the
  // routing table; so does any session long enough to show it was not routine.
  if (f.judgmentKeywords || f.proseKeywords || f.debugKeywords) return null;
  if (f.turns > MAX_TOOL_ADVICE_TURNS) return null;
  if (tier === 'T1' && f.lightKeywords) return 'mechanical';
  if (f.filesEdited === 0 && f.exploreKeywords) return 'exploration';
  if (f.filesEdited >= 1 && f.implementKeywords) return 'implementation';
  return null;
}

/**
 * Claude advice: right tool first, then lower effort. Never another Claude model.
 * @param {import('./features.js').SessionFeatures} f
 * @param {string} tier
 * @param {string[]} reasons  Appended to.
 * @param {typeof ROUTING_ROWS} rows
 * @returns {Advice|null}
 */
function claudeAdvice(f, tier, reasons, rows) {
  const kind = mechanicalJobKind(f, tier);
  const row = kind ? rows[kind] : null;
  // A routing row that itself points at Claude (for example if implementation
  // moves to Opus 5.5) is not a different tool for a Claude session; fall
  // through to effort advice instead.
  if (kind && row && row.provider !== 'claude' && !/claude|opus|sonnet|haiku|fable/i.test(row.model)) {
    reasons.push(
      `This looks like ${kindPhrase(kind)}. ${capitalize(ROUTING_SOURCE)} sends that to ${row.label}, which uses the ${row.pool} instead of your Claude weekly limit.`
    );
    return {
      kind: 'tool',
      model: row.model,
      label: row.label,
      effort: row.effort,
      fromEffort: f.effort,
      jobKind: kind,
      routingRow: row.job,
      source: ROUTING_SOURCE,
      movesPool: true,
    };
  }

  if (tier === 'T1' && effortRank(f.effort) >= effortRank('high')) {
    reasons.push(
      `A light job run at ${f.effort} effort. ${CLAUDE_MODEL_LABEL} at ${LIGHT_SESSION_EFFORT} effort would likely have done the same work with less of your weekly limit.`
    );
    return {
      kind: 'effort',
      model: CLAUDE_MODEL,
      label: `${CLAUDE_MODEL_LABEL} at ${LIGHT_SESSION_EFFORT} effort`,
      effort: LIGHT_SESSION_EFFORT,
      fromEffort: f.effort,
      jobKind: null,
      routingRow: null,
      source: null,
      movesPool: false,
    };
  }
  return null;
}

/**
 * Codex advice: a light or moderate session on the top GPT-6 rung could have
 * used the routing table's implementation model (the ladder's T1 rung).
 * @param {import('./features.js').SessionFeatures} f
 * @param {string} tier
 * @param {any} config
 * @param {string[]} reasons  Appended to.
 * @returns {Advice|null}
 */
function codexAdvice(f, tier, config, reasons) {
  if (tier === 'T3') return null;
  const ladder = (config && config.modelLadders && config.modelLadders.codex) || {};
  const target = String(ladder.T1 || '');
  const top = String(ladder.T3 || '');
  if (!target || !top || target === top) return null;
  if (!sameGptFamily(f.actualModel, top)) return null;
  reasons.push(
    `A ${tier === 'T1' ? 'light' : 'moderate'} job on ${f.actualModel}. ${capitalize(ROUTING_SOURCE)} gives implementation to ${target}, which is enough for this kind of work.`
  );
  return {
    kind: 'model',
    model: target,
    label: target,
    effort: null,
    fromEffort: f.effort,
    jobKind: null,
    routingRow: 'Implementation',
    source: ROUTING_SOURCE,
    movesPool: false,
  };
}

/**
 * True when two GPT model ids share a family name (luna, sol, astra), ignoring
 * the version ("gpt-6-astra" and "gpt-6.1-astra" match).
 * @param {string} a
 * @param {string} b
 */
function sameGptFamily(a, b) {
  const fam = (/** @type {string} */ m) => {
    const lower = String(m || '').toLowerCase();
    if (!lower.startsWith('gpt-')) return '';
    return lower.split('-').pop() || '';
  };
  const fa = fam(a);
  return !!fa && fa === fam(b);
}

/**
 * Config provider key whose weights apply to a pool-moving recommendation.
 * @param {Advice} advice
 * @param {typeof ROUTING_ROWS} rows
 */
function routingProviderFor(advice, rows) {
  for (const row of Object.values(rows)) {
    if (row.model === advice.model) return row.provider === 'antigravity' ? 'gemini' : row.provider;
  }
  return '';
}

/**
 * One storable line for advisor_sessions.recommended_model.
 * @param {Advice|null} advice
 * @param {string} fallback
 */
function recommendationText(advice, fallback) {
  if (!advice) return fallback;
  if (advice.kind === 'effort') return `${advice.model} · ${advice.effort} effort`;
  return advice.model;
}

/** @param {string} kind */
function kindPhrase(kind) {
  if (kind === 'mechanical') return 'mechanical work (renames, formatting, small edits)';
  if (kind === 'exploration') return 'exploration (finding and reading, no files changed)';
  return 'a bounded implementation job';
}

/** @param {string} s */
function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
