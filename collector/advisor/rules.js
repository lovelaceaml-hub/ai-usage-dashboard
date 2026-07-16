// @ts-check
/**
 * Advisor tier rules — the heart of the model advisor, kept as a DATA TABLE so
 * tuning a threshold is a one-line change with no logic edits (per the plan).
 *
 * Tiers: T1 = a light model was adequate (haiku / a Codex mini model),
 *        T2 = a mid model was adequate (sonnet / standard),
 *        T3 = a top model was justified (opus/fable / sol).
 *
 * Rules run top to bottom, FIRST MATCH WINS. Every rule emits a plain-English
 * reason — the advisor never shows a verdict without saying why. Sessions with
 * fewer than MIN_TURNS turns are skipped entirely (too little signal to judge).
 *
 * These are heuristics, not judgments of the work itself: they look at the
 * session's measurable shape (turns, files, subagents, output volume, what the
 * first prompt asked for). Thresholds mirror the approved plan.
 */

/** Sessions with fewer turns than this are not classified at all. */
export const MIN_TURNS = 2;

/** First-prompt keywords suggesting genuinely heavy, open-ended work.
 *  Substring-matched case-insensitively ("migrat" hits migrate/migration). */
export const HEAVY_KEYWORDS = [
  'plan',
  'architect', // architect, architecture
  'refactor',
  'migrat', // migrate, migration
  'redesign',
  'rewrite',
  'overhaul',
  'investigate',
  'debug',
  'audit',
  'from scratch',
];

/** First-prompt keywords suggesting light, mechanical work. */
export const LIGHT_KEYWORDS = [
  'typo',
  'rename',
  'tweak',
  'summar', // summarize, summarise, summary
  'reword',
  'reformat',
  'lint',
  'bump',
  'quick fix',
  'small fix',
  'one-liner',
];

/**
 * Which keyword family the first prompt hits, if any. Heavy wins ties: a prompt
 * that says "refactor this and fix the typo" is still a refactor.
 * @param {string|null|undefined} firstPrompt
 * @returns {"heavy"|"light"|null}
 */
export function promptSignal(firstPrompt) {
  if (!firstPrompt) return null;
  const lower = String(firstPrompt).toLowerCase();
  if (HEAVY_KEYWORDS.some((k) => lower.includes(k))) return 'heavy';
  if (LIGHT_KEYWORDS.some((k) => lower.includes(k))) return 'light';
  return null;
}

/**
 * @typedef {object} SessionFeatures
 * @property {number} turns            top-level assistant events
 * @property {number} outputTokens     total output tokens (main + subagents)
 * @property {number} toolCalls
 * @property {number} filesEdited      distinct files
 * @property {number} subagentCount    subagent assistant events
 * @property {"heavy"|"light"|null} promptSignal
 */

/**
 * The rule table. `when` is a predicate over SessionFeatures; `reason` renders
 * the plain-English explanation for a matched session. Order matters: T3
 * (justified) rules run first so genuinely heavy sessions are never called
 * over-provisioned, then T1 (light-adequate), then the T2 catch-all.
 * @type {Array<{tier:"T1"|"T2"|"T3", id:string,
 *   when:(f:SessionFeatures)=>boolean, reason:(f:SessionFeatures)=>string}>}
 */
export const TIER_RULES = [
  {
    tier: 'T3',
    id: 't3-subagents',
    when: (f) => f.subagentCount >= 1,
    reason: (f) =>
      `Delegated work to subagents (${f.subagentCount} subagent ${f.subagentCount === 1 ? 'turn' : 'turns'}) — orchestration like this is what the top models are for.`,
  },
  {
    tier: 'T3',
    id: 't3-turns',
    when: (f) => f.turns >= 25,
    reason: (f) =>
      `A long back-and-forth (${f.turns} turns) — sustained multi-step work where a top model keeps the thread.`,
  },
  {
    tier: 'T3',
    id: 't3-files',
    when: (f) => f.filesEdited >= 8,
    reason: (f) =>
      `Edited ${f.filesEdited} different files — cross-cutting changes that justify a top model.`,
  },
  {
    tier: 'T3',
    id: 't3-heavy-output',
    when: (f) => f.promptSignal === 'heavy' && f.outputTokens >= 20000,
    reason: (f) =>
      `The first prompt asked for heavy, open-ended work and the session produced ${Math.round(f.outputTokens / 1000)}k output tokens delivering it.`,
  },
  {
    tier: 'T1',
    id: 't1-small',
    when: (f) =>
      f.turns <= 5 && f.filesEdited <= 2 && f.subagentCount === 0 && f.outputTokens <= 5000,
    reason: (f) =>
      `A short session (${f.turns} ${f.turns === 1 ? 'turn' : 'turns'}, ${f.filesEdited} ${f.filesEdited === 1 ? 'file' : 'files'} touched, under 5k output tokens) — squarely in a light model's range.`,
  },
  {
    tier: 'T1',
    id: 't1-light-prompt',
    when: (f) => f.promptSignal === 'light' && f.turns <= 8,
    reason: () =>
      'The first prompt asked for light, mechanical work (a rename, typo, tweak, or summary) and the session stayed small.',
  },
  {
    tier: 'T2',
    id: 't2-default',
    when: () => true,
    reason: (f) =>
      `Ordinary multi-step coding work (${f.turns} turns, ${f.filesEdited} ${f.filesEdited === 1 ? 'file' : 'files'} edited) — a mid-tier model handles this well.`,
  },
];

/**
 * Classify one session's features against the rule table.
 *
 * Confidence is a documented heuristic, not statistics:
 *  - "high"   — a structural rule (subagents/turns/files) matched with plenty of
 *               margin (the triggering metric is at least 1.5x its threshold),
 *               or the tiny-session T1 rule matched with room to spare
 *               (half-or-less of every threshold).
 *  - "medium" — the default: a rule matched but near its threshold, or the
 *               T2 catch-all with unremarkable numbers.
 *  - "low"    — the verdict leaned on the first-prompt keywords alone (keyword
 *               rules), or a T2 fallback sitting close to a T1/T3 boundary.
 *
 * @param {SessionFeatures} features
 * @returns {{tier:"T1"|"T2"|"T3", ruleId:string, reasons:string[],
 *            confidence:"high"|"medium"|"low"}|null}
 *   null when the session is too small to judge (turns < MIN_TURNS).
 */
export function classifyFeatures(features) {
  if (!features || Number(features.turns) < MIN_TURNS) return null;

  const rule = TIER_RULES.find((r) => r.when(features));
  if (!rule) return null; // unreachable: t2-default always matches

  let confidence = 'medium';
  switch (rule.id) {
    case 't3-subagents':
      confidence = features.subagentCount >= 2 ? 'high' : 'medium';
      break;
    case 't3-turns':
      confidence = features.turns >= 38 ? 'high' : 'medium'; // 1.5x the 25-turn threshold
      break;
    case 't3-files':
      confidence = features.filesEdited >= 12 ? 'high' : 'medium'; // 1.5x the 8-file threshold
      break;
    case 't3-heavy-output':
    case 't1-light-prompt':
      confidence = 'low'; // keyword-driven — the weakest signal we use
      break;
    case 't1-small':
      confidence =
        features.turns <= 3 && features.filesEdited <= 1 && features.outputTokens <= 2500
          ? 'high'
          : 'medium';
      break;
    case 't2-default':
      // Near a boundary in either direction -> low.
      confidence =
        features.turns <= 7 || features.turns >= 20 || features.filesEdited >= 6
          ? 'low'
          : 'medium';
      break;
    default:
      confidence = 'medium';
  }

  return { tier: rule.tier, ruleId: rule.id, reasons: [rule.reason(features)], confidence };
}
