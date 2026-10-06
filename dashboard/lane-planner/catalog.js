// dashboard/lane-planner/catalog.js
//
// Pure data module for the Lane Planner: the model catalog, the role
// enum, the shared defaults, and the built in presets. No server, no
// DOM, no network. This file must run under plain `node` and under a
// browser ES module import equally, so it imports nothing and reaches
// for nothing beyond the language itself.
//
// This module, rules.js, and generator.js are the settled interface the
// rest of the Lane Planner (the page in Lane 2, the server API in Lane
// 3) builds against. Every shape below is deliberate; changing a field
// name or an id here is an interface break for both of those lanes.

/**
 * The six slot roles a lane or a reviewer assignment can carry.
 * `reviewer` and `coordinator` are not values a lane's own `role` field
 * takes in the Layout JSON (reviewer lives nested under a writer lane
 * as `lane.reviewer`, and coordinator lives at `layout.coordinator`),
 * but both are still real roles a model can be checked against, so they
 * are part of this enum.
 */
export const ROLES = Object.freeze({
  WRITER: 'writer',
  REVIEWER: 'reviewer',
  CRITIC: 'critic',
  RESEARCHER: 'researcher',
  INTEGRATION: 'integration',
  COORDINATOR: 'coordinator',
});

// Antigravity models offer only three effort tiers; every other runtime
// offers the full five tier scale, matching Decisions locked item 7.
const ANTIGRAVITY_EFFORTS = Object.freeze(['low', 'medium', 'high']);
const FULL_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);

// Every role a card can be dropped into. Opus 5.5 is the one Claude
// model in use (Anthony's ruling, 2026-10-01: "only use opus 5.5"), so it
// carries every role, coordinator and integration included.
const ALL_ROLES = Object.freeze([
  ROLES.WRITER,
  ROLES.REVIEWER,
  ROLES.CRITIC,
  ROLES.RESEARCHER,
  ROLES.COORDINATOR,
  ROLES.INTEGRATION,
]);

/**
 * The current model cards, matching the routing table at
 * /Users/anthony/.claude/skills/steps/references/routing.md exactly
 * (2026-10-06): Opus 5.5 (Claude), gpt-6-luna, gpt-6.1-sol and gpt-6-astra
 * (Codex), and Gemini 3.8 Flash (Antigravity). Only these appear in the
 * tray, the pickers, and the defaults.
 *
 * Field notes:
 * - `runtime` is which CLI actually executes the model: 'claude' (this
 *   CLI, direct), 'codex-dispatch' (Codex, dispatched through the
 *   codex-dispatch skill), or 'agy' (Antigravity's own CLI). This is
 *   the value the generator maps to the setup line's "Lane: Claude |
 *   Codex | Antigravity" label.
 * - `provider` is which bucket in status.json's `providers` object
 *   gates this model: 'claude', 'codex', or 'antigravity'. Every Codex
 *   model shares the single `codex` provider entry.
 * - `poolKeys` is always a two element tuple `[primaryWindowKey,
 *   secondaryWindowKey]`, read against `status.providers[provider]
 *   .windows[].key`. A model with only one real gating window (every
 *   Codex model shares Codex's single `primary` window) carries `null`
 *   as its secondary key; `rules.js#poolStateFor` treats a null key as
 *   "no such window" rather than as a real, always unknown window.
 * - `allowedRoles` lists the lane roles this model may be dropped into.
 *   Gemini is writer, critic, or researcher only, never reviewer,
 *   matching the "Gemini writes, Claude reviews" rule in the routing
 *   table. Luna writes, Sol reviews (document and fact review, and diffs
 *   Claude wrote), Astra critiques.
 * - `efforts` is the ordered list of effort tiers this model's picker
 *   offers.
 * - `coordinatorOnly` is kept for older callers; no current card is
 *   coordinator only (Fable 5.1, the one that was, is retired).
 * - `retired` is false on every current card and true on every card in
 *   RETIRED_MODELS below.
 * - `resultsModels` lists the exact model names the helper usage log
 *   (and so GET /api/results) records for this card, used to match a
 *   card to its track record. Exact names only: a card never borrows the
 *   numbers of an older version of the same model.
 */
export const MODELS = Object.freeze([
  Object.freeze({
    id: 'opus-5-5',
    label: 'Opus 5.5',
    runtime: 'claude',
    provider: 'claude',
    poolKeys: Object.freeze(['seven_day', 'five_hour']),
    allowedRoles: ALL_ROLES,
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: false,
    resultsModels: Object.freeze(['claude-opus-5-5', 'opus-5-5', 'claude-opus-5.5', 'opus-5.5']),
  }),
  Object.freeze({
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.WRITER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: false,
    resultsModels: Object.freeze(['gpt-6-luna']),
  }),
  Object.freeze({
    id: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.REVIEWER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: false,
    resultsModels: Object.freeze(['gpt-6.1-sol']),
  }),
  Object.freeze({
    id: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.CRITIC]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: false,
    resultsModels: Object.freeze(['gpt-6-astra']),
  }),
  Object.freeze({
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    runtime: 'agy',
    provider: 'antigravity',
    poolKeys: Object.freeze(['gemini_bucket', 'gemini_weekly_bucket']),
    allowedRoles: Object.freeze([ROLES.WRITER, ROLES.CRITIC, ROLES.RESEARCHER]),
    efforts: ANTIGRAVITY_EFFORTS,
    coordinatorOnly: false,
    retired: false,
    // The log writes Gemini with its effort folded into the name
    // ("gemini-3.8-flash-high"); trackRecordFor in rules.js splits it.
    resultsModels: Object.freeze(['gemini-3.8-flash']),
  }),
]);

/**
 * Retired model cards (Anthony's rulings of 2026-09-10, 2026-09-23,
 * 2026-10-01 and 2026-10-06, when gpt-6-sol gave way to gpt-6.1-sol). They never appear in the tray, a picker, or a default,
 * but they stay here, unchanged apart from `retired: true`, so that:
 * - a saved layout or an imported plan that names one still loads, shows
 *   the old name marked "retired" with a warning, and is never silently
 *   swapped for a current model;
 * - `findModel` still resolves every old id, which
 *   /Users/anthony/.claude/scripts/pool-preflight.mjs relies on.
 */
export const RETIRED_MODELS = Object.freeze([
  Object.freeze({
    id: 'fable-5-1',
    label: 'Fable 5.1',
    runtime: 'claude',
    provider: 'claude',
    poolKeys: Object.freeze(['seven_day_fable', 'five_hour']),
    allowedRoles: Object.freeze([ROLES.COORDINATOR, ROLES.INTEGRATION]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: true,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'opus-5',
    label: 'Opus 5',
    runtime: 'claude',
    provider: 'claude',
    poolKeys: Object.freeze(['seven_day', 'five_hour']),
    allowedRoles: Object.freeze([ROLES.WRITER, ROLES.REVIEWER, ROLES.CRITIC, ROLES.RESEARCHER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'sonnet-5',
    label: 'Sonnet 5',
    runtime: 'claude',
    provider: 'claude',
    poolKeys: Object.freeze(['seven_day', 'five_hour']),
    allowedRoles: Object.freeze([ROLES.WRITER, ROLES.REVIEWER, ROLES.CRITIC, ROLES.RESEARCHER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'haiku-4-5',
    label: 'Haiku 4.5',
    runtime: 'claude',
    provider: 'claude',
    poolKeys: Object.freeze(['seven_day', 'five_hour']),
    allowedRoles: Object.freeze([ROLES.WRITER, ROLES.REVIEWER, ROLES.CRITIC, ROLES.RESEARCHER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.WRITER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'gpt-6-sol',
    label: 'GPT-6 Sol',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.REVIEWER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'gpt-5.6-sol',
    label: 'GPT-5.6 Sol',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.CRITIC]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'gpt-5.6-terra',
    label: 'GPT-5.6 Terra',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.REVIEWER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'gpt-5.3-codex-spark',
    label: 'GPT-5.3 Codex Spark',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['spark', 'spark_weekly']),
    allowedRoles: Object.freeze([ROLES.WRITER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
  Object.freeze({
    id: 'gemini-3.1-pro',
    label: 'Gemini 3.1 Pro',
    runtime: 'agy',
    provider: 'antigravity',
    poolKeys: Object.freeze(['gemini_bucket', 'gemini_weekly_bucket']),
    allowedRoles: Object.freeze([ROLES.WRITER, ROLES.CRITIC, ROLES.RESEARCHER]),
    efforts: ANTIGRAVITY_EFFORTS,
    coordinatorOnly: false,
    retired: true,
    resultsModels: Object.freeze([]),
  }),
]);

/**
 * Every card, current first, then retired. Used wherever an id or a
 * label written in a saved layout or a plan file has to be recognized
 * (findModel, the plan parser), never for what is offered to pick.
 */
export const ALL_MODELS = Object.freeze([...MODELS, ...RETIRED_MODELS]);

/**
 * Looks up a model card by id, current or retired. Returns null when the
 * id is unknown. A retired card carries `retired: true`; callers that
 * offer choices use MODELS instead.
 */
export function findModel(modelId) {
  return ALL_MODELS.find((model) => model.id === modelId) || null;
}

/** True when `modelId` names a retired card. False for current and unknown ids. */
export function isRetiredModel(modelId) {
  const model = findModel(modelId);
  return Boolean(model && model.retired);
}

/**
 * The name a picker or a slot shows for a card: its label, with
 * " (retired)" after it for a retired card.
 */
export function modelDisplayLabel(model) {
  if (!model) return '';
  return model.retired ? `${model.label} (retired)` : model.label;
}

/**
 * The cards a picker offers: every current card (only those allowed in
 * `role` when one is given), plus the card `currentId` names when that
 * card is retired, so a loaded plan's retired choice stays visible and
 * selected instead of the picker silently showing a different model.
 */
export function pickerModels(currentId, role) {
  const current = role ? MODELS.filter((m) => m.allowedRoles.includes(role)) : [...MODELS];
  const named = currentId ? findModel(currentId) : null;
  if (named && named.retired && !current.includes(named)) current.push(named);
  return current;
}

/**
 * Shared defaults. `reviewer` and `completionReviewer` are the default
 * model plus effort a fresh writer lane or the integration lane gets
 * before Anthony changes it, per Decisions locked item 5 and the
 * 2026-10-01 ruling that every Claude-side review is Opus 5.5.
 * `coordinator` is the default coordinator (and so integration lane)
 * model. `hygiene` is the packed "model-id-effort" string form used only
 * for the hygiene field (every other model reference in the Layout JSON
 * is a plain `{ modelId, effort }` pair; hygiene alone is a single token
 * because it is never a droppable slot, only a fixed sweep line).
 * `writerFallback` is the declared spill target for a Codex or
 * Antigravity build lane, matching the routing table's Implementation
 * row: at 80 percent, Gemini 3.8 Flash (High). An Opus 5.5 lane gets no
 * default fallback: it waits for the Claude reset instead (routing
 * table, 2026-10-02; see defaultFallbackFor in assign.js).
 */
export const DEFAULTS = Object.freeze({
  reviewer: Object.freeze({ modelId: 'opus-5-5', effort: 'high' }),
  completionReviewer: Object.freeze({ modelId: 'opus-5-5', effort: 'high' }),
  coordinator: Object.freeze({ modelId: 'opus-5-5', effort: 'high' }),
  hygiene: 'gemini-3.8-flash-low',
  writerFallback: Object.freeze({ modelId: 'gemini-3.8-flash', effort: 'high' }),
});

/**
 * Shared team defaults per Settled interfaces.
 */
export const TEAM_DEFAULTS = Object.freeze({
  maxRounds: 3,
  stopOn: 'the landing review returns PASS',
  review: Object.freeze({ modelId: 'opus-5-5', effort: 'high' }),
});

/**
 * Returns a fully defaulted team object from a partial team template.
 * Never mutates its argument.
 */
export function makeTeam(partial = {}) {
  const p = partial || {};
  let review = null;
  if ('review' in p) {
    review = p.review ? { ...p.review } : null;
  } else if (TEAM_DEFAULTS.review) {
    review = { ...TEAM_DEFAULTS.review };
  }

  const loopPartial = p.loop && typeof p.loop === 'object' ? p.loop : null;
  const judge = loopPartial?.judge ? { ...loopPartial.judge } : null;
  const suppliedStopOn = loopPartial?.stopOn;
  const emptyStopOn = suppliedStopOn == null ||
    (typeof suppliedStopOn === 'string' && suppliedStopOn.trim() === '');
  const stopOn = !loopPartial
    ? null
    : judge
      ? (emptyStopOn ? TEAM_DEFAULTS.stopOn : suppliedStopOn)
      : (emptyStopOn ? null : suppliedStopOn);
  const loop = {
    maxRounds: loopPartial?.maxRounds ?? TEAM_DEFAULTS.maxRounds,
    judge,
    stopOn,
  };

  return {
    ...p,
    id: p.id ?? '',
    name: p.name ?? '',
    mandate: p.mandate ?? '',
    members: Array.isArray(p.members) ? [...p.members] : [],
    review,
    loop,
    handsTo: Array.isArray(p.handsTo) ? [...p.handsTo] : [],
    dependsOn: Array.isArray(p.dependsOn) ? [...p.dependsOn] : [],
  };
}

/**
 * Built in layouts a page can offer without Anthony building them by
 * hand. Version 1 ships exactly one: "Last run shape", mirroring the
 * 2026-09-04 parallel run (Decisions locked item 7).
 *
 * Shape: each preset is `{ id, label, description, lanes }`, where
 * `lanes` is a list of partial lane templates in the same field
 * vocabulary as a Layout JSON lane (role, title, modelId, effort, and
 * so on), minus the `id` and `dependsOn` fields, since a preset is
 * applied into a fresh layout that assigns those itself once the
 * lane's position in the list is known. A lane entry with
 * `modelId: null` describes an empty slot the preset creates so the
 * count of slots matches the mirrored run, without pre-filling a
 * model card onto it.
 */
export const PRESETS = Object.freeze([
  Object.freeze({
    id: 'last-run-shape',
    label: 'Last run shape',
    description:
      'The 2026-09-04 run shape with today\'s models: one Opus 5.5 critic, four empty writer slots, one empty researcher slot, and the integration lane run by Opus 5.5 with the default Opus 5.5 completion review.',
    lanes: Object.freeze([
      Object.freeze({
        role: ROLES.CRITIC,
        title: 'Attack this plan',
        modelId: 'opus-5-5',
        effort: 'high',
        readOnly: true,
        fallback: null,
      }),
      Object.freeze({
        role: ROLES.WRITER,
        title: '',
        modelId: null,
        effort: null,
        fallback: Object.freeze({ ...DEFAULTS.writerFallback }),
      }),
      Object.freeze({
        role: ROLES.WRITER,
        title: '',
        modelId: null,
        effort: null,
        fallback: Object.freeze({ ...DEFAULTS.writerFallback }),
      }),
      Object.freeze({
        role: ROLES.WRITER,
        title: '',
        modelId: null,
        effort: null,
        fallback: Object.freeze({ ...DEFAULTS.writerFallback }),
      }),
      Object.freeze({
        role: ROLES.WRITER,
        title: '',
        modelId: null,
        effort: null,
        fallback: Object.freeze({ ...DEFAULTS.writerFallback }),
      }),
      Object.freeze({ role: ROLES.RESEARCHER, title: '', modelId: null, effort: null, fallback: null }),
      Object.freeze({
        role: ROLES.INTEGRATION,
        title: 'Integration',
        modelId: DEFAULTS.coordinator.modelId,
        completionReviewer: Object.freeze({ ...DEFAULTS.completionReviewer }),
        hygiene: DEFAULTS.hygiene,
        fallback: null,
      }),
    ]),
  }),
]);
