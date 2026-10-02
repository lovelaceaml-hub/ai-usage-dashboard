// @ts-check
/**
 * collector/advisor/routing.js
 *
 * The Advisor's copy of the routing table's "right tool" rows, kept in ONE
 * constant so a routing change is a one-line edit here and nowhere else. The
 * source of truth is the routing table in the `steps` skill
 * (references/routing.md, "What runs where"). The rules engine, the weekly
 * report and the Advisor tab all read these rows; nothing else names a tool.
 *
 * Anthony's ruling of 2026-10-01: Claude work is Opus 5.5 only. The Advisor
 * may suggest a lower effort on Opus 5.5 or one of the tools below, and never
 * a different (smaller) Claude model.
 */

/** The only Claude model the Advisor ever names. */
export const CLAUDE_MODEL = 'claude-opus-5-5';

/** Human label for CLAUDE_MODEL. */
export const CLAUDE_MODEL_LABEL = 'Opus 5.5';

/** Where the rows below come from, as shown to Anthony. */
export const ROUTING_SOURCE = 'the routing table';

/**
 * Right-tool rows by kind of job. Each row is one line on purpose: to follow a
 * routing-table change, edit that row's line only.
 * provider: the session provider whose pool the tool spends.
 * @type {Readonly<Record<'mechanical'|'exploration'|'implementation', Readonly<{job:string, provider:string, model:string, label:string, effort:string, pool:string}>>>}
 */
export const ROUTING_ROWS = Object.freeze({
  mechanical: Object.freeze({ job: 'Bulk mechanical batch, renames, small edits', provider: 'antigravity', model: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Low)', effort: 'low', pool: 'Antigravity Gemini pool' }),
  exploration: Object.freeze({ job: 'Codebase exploration, bulk sweeps', provider: 'antigravity', model: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (High)', effort: 'high', pool: 'Antigravity Gemini pool' }),
  implementation: Object.freeze({ job: 'Implementation (run from Claude: Opus 5.5, ruling of 2026-10-02)', provider: 'claude', model: 'claude-opus-5-5', label: 'Opus 5.5 \u00b7 high', effort: 'high', pool: 'Claude weekly pool' }),
});

/** Effort levels, lowest first, as Claude Code and Codex record them. */
export const EFFORT_ORDER = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

/** The effort the Advisor suggests for a light Opus 5.5 session run at high or above. */
export const LIGHT_SESSION_EFFORT = 'medium';

/**
 * Rank of an effort level (-1 when unknown or not recorded).
 * @param {string|null|undefined} effort
 * @returns {number}
 */
export function effortRank(effort) {
  return EFFORT_ORDER.indexOf(String(effort || '').toLowerCase());
}

/**
 * True when a model id names a Claude model other than Opus 5.5 (Sonnet, Haiku,
 * Fable, an older Opus, or any other Claude family). Used as the last guard
 * before any Claude recommendation leaves the Advisor.
 * @param {string|null|undefined} model
 * @returns {boolean}
 */
export function isSmallerClaudeName(model) {
  const lower = String(model || '').toLowerCase();
  if (!lower) return false;
  if (lower.includes('opus-5-5') || lower.includes('opus 5.5')) return false;
  return /\b(sonnet|haiku|fable|opus|claude)\b/.test(lower.replace(/[-_.]/g, ' '));
}
