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

/**
 * The model cards (ten, plus the three GPT-6 cards added 2026-09-23), derived from the routing table at
 * /Users/anthony/.claude/skills/steps/references/routing.md and the
 * Decisions locked list.
 *
 * Field notes:
 * - `runtime` is which CLI actually executes the model: 'claude' (this
 *   CLI, direct), 'codex-dispatch' (Codex, dispatched through the
 *   codex-dispatch skill), or 'agy' (Antigravity's own CLI). This is
 *   the value the generator maps to the setup line's "Lane: Claude |
 *   Codex | Antigravity" label.
 * - `provider` is which bucket in status.json's `providers` object
 *   gates this model: 'claude', 'codex', or 'antigravity'. It usually
 *   matches `runtime` one for one, except that every Codex model
 *   (Luna, Sol, Terra, Spark) shares the single `codex` provider entry
 *   even though they are gated by different window keys inside it.
 * - `poolKeys` is always a two element tuple `[primaryWindowKey,
 *   secondaryWindowKey]`, read against `status.providers[provider]
 *   .windows[].key`. A model with only one real gating window (Luna,
 *   Sol, Terra all share Codex's single `primary` window) carries
 *   `null` as its secondary key; `rules.js#poolStateFor` treats a null
 *   key as "no such window" rather than as a real, always unknown
 *   window.
 * - `allowedRoles` lists the lane roles this model may be dropped into.
 *   Gemini models are writer, critic, or researcher only, never
 *   reviewer, matching the "Gemini writes, Claude reviews" rule in the
 *   routing table. Fable is coordinator and integration only.
 * - `efforts` is the ordered list of effort tiers this model's picker
 *   offers.
 * - `coordinatorOnly` is true only for Fable 5.1: the rules and the UI
 *   both use it to keep Fable out of every work slot's drop target.
 */
export const MODELS = Object.freeze([
  Object.freeze({
    id: 'fable-5-1',
    label: 'Fable 5.1',
    runtime: 'claude',
    provider: 'claude',
    poolKeys: Object.freeze(['seven_day_fable', 'five_hour']),
    allowedRoles: Object.freeze([ROLES.COORDINATOR, ROLES.INTEGRATION]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: true,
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
  }),
  // GPT-6 family (Anthony, 2026-09-23): the executor, document/fact
  // reviewer, and critic moved off the 5.6 models, which Codex now marks
  // "Older". Same roles as the 5.6 entries above: Luna -> gpt-6-luna,
  // Terra -> gpt-6-sol, Sol -> gpt-6-astra. The 5.6 entries stay so
  // older plans and history still resolve.
  Object.freeze({
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    runtime: 'codex-dispatch',
    provider: 'codex',
    poolKeys: Object.freeze(['primary', null]),
    allowedRoles: Object.freeze([ROLES.WRITER]),
    efforts: FULL_EFFORTS,
    coordinatorOnly: false,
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
  }),
]);

/** Looks up a model card by id. Returns null when the id is unknown. */
export function findModel(modelId) {
  return MODELS.find((model) => model.id === modelId) || null;
}

/**
 * Shared defaults. `reviewer` and `completionReviewer` are the default
 * model plus effort a fresh writer lane or the integration lane gets
 * before Anthony changes it, per Decisions locked item 5. `hygiene` is
 * the packed "model-id-effort" string form used only for the hygiene
 * field (every other model reference in the Layout JSON is a plain
 * `{ modelId, effort }` pair; hygiene alone is a single token because
 * it is never a droppable slot, only a fixed sweep line). `writerFallback`
 * is the declared spill target for a build lane, matching the routing
 * table's spill chain: when a writer's primary model's pool is full,
 * this is the model and effort it falls back to.
 */
export const DEFAULTS = Object.freeze({
  reviewer: Object.freeze({ modelId: 'sonnet-5', effort: 'high' }),
  completionReviewer: Object.freeze({ modelId: 'opus-5', effort: 'high' }),
  hygiene: 'gemini-3.8-flash-low',
  writerFallback: Object.freeze({ modelId: 'sonnet-5', effort: 'high' }),
});

/**
 * Shared team defaults per Settled interfaces.
 */
export const TEAM_DEFAULTS = Object.freeze({
  maxRounds: 3,
  stopOn: 'the landing review returns PASS',
  review: Object.freeze({ modelId: 'sonnet-5', effort: 'high' }),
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
      'Mirrors the 2026-09-04 run: one Opus 5 critic, four empty writer slots, one empty researcher slot, and the integration lane with the default Opus 5 completion review.',
    lanes: Object.freeze([
      Object.freeze({
        role: ROLES.CRITIC,
        title: 'Attack this plan',
        modelId: 'opus-5',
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
        modelId: DEFAULTS.completionReviewer === null ? null : 'fable-5-1',
        completionReviewer: Object.freeze({ ...DEFAULTS.completionReviewer }),
        hygiene: DEFAULTS.hygiene,
        fallback: null,
      }),
    ]),
  }),
]);
