// dashboard/lane-planner/rules.js
//
// Pure rule checks for the Lane Planner: pool state lookup against a
// live status.json shaped object, the layout wide warning sweep, and the
// track-record badge text built from GET /api/results.
// No server, no DOM, no network. Runs under plain `node` and under a
// browser ES module import equally.

import { ROLES, findModel, isRetiredModel } from './catalog.js';

// 10 minute staleness guard per the steps skill's "Live usage advice".
const STALENESS_GUARD_MS = 10 * 60 * 1000;

function isProviderFresh(providerStatus, generatedAt) {
  if (!providerStatus || providerStatus.stale === true) {
    return false;
  }
  if (!providerStatus.lastSuccessAt) {
    return false;
  }
  const lastSuccessTime = Date.parse(providerStatus.lastSuccessAt);
  if (Number.isNaN(lastSuccessTime)) {
    return false;
  }
  const genTime = generatedAt ? Date.parse(generatedAt) : NaN;
  const referenceTime = Number.isNaN(genTime) ? Date.now() : genTime;
  const age = referenceTime - lastSuccessTime;
  return age <= STALENESS_GUARD_MS;
}

/**
 * Reads one window (by key) off a provider entry from a status.json
 * shaped object and resolves it into one of three states:
 *
 * 1. Live (known):
 *    The window has a valid numeric utilization, is not marked expired
 *    or suspect, and its provider is present and not stale.
 *    Returns `{ key, known: true, lapsed: false, percent, resetsAt, ... }`.
 *
 * 2. Reset (lapsed):
 *    The window carries `expired: true`, is not marked suspect, does not
 *    carry `limitReached: true`, and belongs to a fresh provider
 *    (`stale !== true` and `lastSuccessAt` parses and is no older than
 *    the 10 minute staleness guard).
 *    This represents a window that lapsed on a provider entry read moments
 *    ago; the 0 is not a confirmed live reading.
 *    It carries `percent: 0` and `lapsed: true`, and raises no warning,
 *    recorded as a lapsed window rather than a confirmed live reading.
 *    Returns `{ key, known: true, lapsed: true, percent: 0, resetsAt, ... }`.
 *
 * 3. Unknown:
 *    Every other case is unmeasurable and cannot be trusted as 0 percent:
 *    - the key itself is null (this model has no such window at all), or
 *    - the provider entry is missing from `status.providers`, or
 *    - the provider entry has `stale: true`, or
 *    - the window itself is missing from the provider's `windows` array, or
 *    - the window carries `suspect: true` (frozen reading), or
 *    - the window carries `expired: true` on a stale provider or without
 *      a fresh `lastSuccessAt` inside the staleness guard, or
 *    - the window carries `expired: true` and `limitReached: true`, even
 *      on a fresh provider (the provider still reports the limit reached), or
 *    - the window's `utilization` is not a finite number.
 *    Returns `{ key, known: false, lapsed: false, reason: '...' }`.
 *
 * This mirrors the routing table's amended rule 3: lapsed windows on fresh
 * providers count as reset to 0 percent headroom, while missing, suspect,
 * stale, or unconfirmed expired windows remain unknown, never 0.
 */
function resolveWindow(providerStatus, key, generatedAt) {
  if (key == null) {
    return { key, known: false, lapsed: false, reason: 'this model has no window for this pool slot' };
  }
  if (!providerStatus) {
    return { key, known: false, lapsed: false, reason: 'provider is missing from status.json' };
  }
  if (providerStatus.stale === true) {
    return { key, known: false, lapsed: false, reason: 'status.json marks this provider stale' };
  }
  const windows = Array.isArray(providerStatus.windows) ? providerStatus.windows : [];
  const window = windows.find((candidate) => candidate && candidate.key === key);
  if (!window) {
    return { key, known: false, lapsed: false, reason: `window "${key}" is missing from status.json` };
  }
  if (window.suspect === true) {
    return { key, known: false, lapsed: false, reason: `window "${key}" is marked suspect (its number looks frozen)` };
  }
  if (window.expired === true) {
    if (isProviderFresh(providerStatus, generatedAt)) {
      if (window.limitReached === true) {
        return {
          key,
          known: false,
          lapsed: false,
          reason: `window "${key}" is expired and its provider reports the limit reached`,
        };
      }
      return {
        key,
        known: true,
        lapsed: true,
        percent: 0,
        resetsAt: window.resetsAt ?? null,
        resetsFriendly: window.resetsFriendly ?? null,
        resetsCountdown: window.resetsCountdown ?? null,
      };
    }
    return { key, known: false, lapsed: false, reason: `window "${key}" is expired` };
  }
  if (typeof window.utilization !== 'number' || !Number.isFinite(window.utilization)) {
    return { key, known: false, lapsed: false, reason: `window "${key}" has no numeric utilization` };
  }
  return {
    key,
    known: true,
    lapsed: false,
    percent: window.utilization,
    resetsAt: window.resetsAt ?? null,
    resetsFriendly: window.resetsFriendly ?? null,
    resetsCountdown: window.resetsCountdown ?? null,
  };
}

/**
 * Resolves a model's pool state against a status.json shaped object.
 *
 * Returns `{ percent, resetsAt, unknown, lapsed, reason, resetsFriendly,
 * resetsCountdown, partial, partialWindowKey, partialReason }`.
 * `percent` and `resetsAt` are `null` whenever `unknown` is true;
 * in the reset case, `percent` is 0, `unknown` is false, and `lapsed` is
 * true. `unknown` is never used to paper over a real number, and a real
 * number is never defaulted to 0 when a window cannot be read.
 * `resetsFriendly` and `resetsCountdown` are the same precomputed
 * phrasing carried straight off the winning window (per the status
 * contract's `resetsFriendly`/`resetsCountdown` fields); they are
 * `null` whenever the window did not supply them, including whenever
 * `unknown` is true.
 *
 * Design choice, since the routing table's "worst of its two windows"
 * language does not say how to combine one known and one unknown
 * window: if at least one of the model's two windows reports a real
 * number (or is reset/lapsed), that worst known number is what the card shows,
 * so a window that is genuinely at 100 percent is never hidden behind
 * an unrelated stale or missing second window. Only when every window
 * this model has is unmeasurable does the whole card read as unknown.
 * A lapsed window counts as readable for the partial logic.
 *
 * `partial` names the other half of that same design choice: showing
 * the worst known number must never let a bad gating window hide
 * silently behind a healthy companion. Whenever this model has two
 * configured windows and exactly one of them cannot be read, `partial`
 * is `true`, `partialWindowKey` names the unreadable window's key, and
 * `partialReason` carries its reason, even though `unknown` stays
 * `false` and `percent` still shows the other window's number.
 * `partial` is `false` (and both companion fields `null`) whenever
 * every configured window is readable, whenever only one window is
 * configured at all, and whenever `unknown` is `true` (every window
 * unreadable is the `unknown` case, not the `partial` case).
 *
 * `lapsed` is sticky, not tied to which window the reduce below picks
 * for `percent`/`resetsAt`: it is `true` whenever any known window is
 * lapsed, even when a live sibling window reports the same or a higher
 * percent and therefore wins that reduce. Without this, a lapsed window
 * (percent 0) sitting next to a live sibling reading 0 percent or more
 * would have its lapsed marker silently dropped, and the result would
 * read like a fully confirmed live reading. The reduce's own tie-break
 * (prefer a live candidate over a lapsed one at an equal percent) still
 * only decides which window's `resetsAt`/`resetsFriendly`/
 * `resetsCountdown` gets carried; it never decides the `lapsed` flag.
 */
export function poolStateFor(modelId, status) {
  const model = findModel(modelId);
  if (!model) {
    return {
      percent: null,
      resetsAt: null,
      unknown: true,
      lapsed: false,
      reason: `unknown model id "${modelId}"`,
      resetsFriendly: null,
      resetsCountdown: null,
      partial: false,
      partialWindowKey: null,
      partialReason: null,
    };
  }

  const providerStatus = status && status.providers ? status.providers[model.provider] : null;
  const [primaryKey, secondaryKey] = model.poolKeys;
  const primary = resolveWindow(providerStatus, primaryKey, status?.generatedAt);
  const secondary = secondaryKey == null ? null : resolveWindow(providerStatus, secondaryKey, status?.generatedAt);

  const candidates = [primary, secondary].filter(Boolean);
  const known = candidates.filter((candidate) => candidate.known);
  const unreadable = candidates.filter((candidate) => !candidate.known);

  if (known.length === 0) {
    const uniqueReasons = [...new Set(candidates.map((candidate) => candidate.reason))];
    const reason = uniqueReasons.join('; ') || 'no pool window is configured for this model';
    return {
      percent: null,
      resetsAt: null,
      unknown: true,
      lapsed: false,
      reason,
      resetsFriendly: null,
      resetsCountdown: null,
      partial: false,
      partialWindowKey: null,
      partialReason: null,
    };
  }

  const worst = known.reduce((worstSoFar, candidate) => {
    if (candidate.percent > worstSoFar.percent) {
      return candidate;
    }
    if (candidate.percent === worstSoFar.percent && worstSoFar.lapsed && !candidate.lapsed) {
      return candidate;
    }
    return worstSoFar;
  });
  const partialCandidate = unreadable.length > 0 ? unreadable[0] : null;
  return {
    percent: worst.percent,
    resetsAt: worst.resetsAt,
    unknown: false,
    lapsed: known.some((candidate) => candidate.lapsed),
    reason: null,
    resetsFriendly: worst.resetsFriendly ?? null,
    resetsCountdown: worst.resetsCountdown ?? null,
    partial: partialCandidate !== null,
    partialWindowKey: partialCandidate ? partialCandidate.key : null,
    partialReason: partialCandidate ? partialCandidate.reason : null,
  };
}

function labelFor(modelId) {
  const model = findModel(modelId);
  return model ? model.label : modelId;
}

// The Claude model in use. Retired Claude cards (Opus 5, Fable 5.1) are
// reported by model-retired instead, so they are not listed here.
function isOpus(modelId) {
  return modelId === 'opus-5-5';
}

/**
 * Pushes `model-retired` when `modelId` names a retired card and returns
 * true, so the caller can skip that slot's pool and role checks (a
 * retired model's pool says nothing useful; the fix is to pick a current
 * model). `where` is the plain-words description of the slot, e.g.
 * "lane L1" or "lane L1's reviewer".
 */
function pushRetiredWarning(warnings, slotId, modelId, where, extra = {}) {
  if (!modelId || !isRetiredModel(modelId)) return false;
  warnings.push({
    slotId,
    ...extra,
    code: 'model-retired',
    message: `${labelFor(modelId)} is retired, but ${where} still names it. Pick a current model; nothing was changed for you.`,
  });
  return true;
}

function pushPoolWarnings(warnings, slotId, modelId, status) {
  if (!modelId) return;
  const pool = poolStateFor(modelId, status);
  if (pool.unknown) {
    warnings.push({
      slotId,
      code: 'pool-unknown',
      message: `${labelFor(modelId)}'s pool is unknown: ${pool.reason}.`,
    });
    return;
  }

  if (pool.partial) {
    warnings.push({
      slotId,
      code: 'pool-unknown',
      message: `${labelFor(modelId)}'s ${pool.partialWindowKey} window is unreadable: ${pool.partialReason}; the shown percent comes from the other window.`,
    });
  }

  if (typeof pool.percent === 'number' && pool.percent >= 100) {
    let resetText = '';
    if (pool.resetsFriendly) {
      resetText = `, resets ${pool.resetsFriendly}`;
      if (pool.resetsCountdown) {
        resetText += ` (${pool.resetsCountdown})`;
      }
    } else if (pool.resetsAt) {
      resetText = `, resets ${pool.resetsAt}`;
    }
    warnings.push({
      slotId,
      code: 'pool-full',
      message: `${labelFor(modelId)}'s pool is at 100 percent${resetText}.`,
    });
  }
}

/**
 * Pushes `role-not-allowed` when `modelId` is not on its model card's
 * `allowedRoles` list for the given slot `role`. Silently does nothing
 * for a null or empty `modelId`, and for a `modelId` the catalog does
 * not recognize (that case is `pool-unknown`'s job via the "unknown
 * model id" reason, not this check's).
 */
function pushRoleWarning(warnings, slotId, modelId, role) {
  if (!modelId) return;
  const model = findModel(modelId);
  if (!model) return;
  if (!model.allowedRoles.includes(role)) {
    warnings.push({
      slotId,
      code: 'role-not-allowed',
      message: `${model.label} is not allowed in a ${role} slot. It may fill: ${model.allowedRoles.join(', ')}.`,
    });
  }
}

// Narrowed on 2026-09-06 (Lane Planner Follow-ups, F6): Opus in a critic
// slot is the ordinary attacker and no longer warns; writer and researcher
// slots still do. Since 2026-10-02 this names Opus 5.5, the one Claude
// model in use; retired cards are caught by model-retired instead.
const FANOUT_ROLES = Object.freeze([ROLES.WRITER, ROLES.RESEARCHER]);

/**
 * Sweeps a Layout JSON object for every routing rule violation, per
 * Decisions locked item 6. Warnings never block: this function only
 * reports them, shaped `{ slotId, code, message }`. `slotId` is a lane
 * id for a lane's own model slot, `<laneId>:reviewer` or
 * `<laneId>:completionReviewer` for a nested reviewer slot, or `null`
 * for a layout wide finding (`missing-critic`) that names no single
 * slot.
 *
 * Warning codes:
 * - `pool-full`: the assigned model's gating pool reads 100 percent.
 * - `pool-unknown`: the assigned model's gating pool cannot be read
 *   (missing, suspect, unconfirmed expired, or stale window), or the model has two
 *   configured windows and only one of them can be read (`partial` in
 *   `poolStateFor`'s return), in which case the message names the
 *   unreadable window and notes that the shown percent comes from the
 *   other one.
 * - `fanout-on-opus-or-fable`: Opus 5.5 is assigned to a writer or
 *   researcher lane (a critic slot is exempt since 2026-09-06). This does
 *   not apply to a reviewer or completion reviewer slot, where Opus 5.5
 *   is the ordinary default. The code keeps its old name so overrides
 *   already recorded in plan files still match.
 * - `writer-grades-self`: a lane's own model matches its reviewer's or
 *   its completion reviewer's model. Not raised for the integration lane
 *   on Opus 5.5 with an Opus 5.5 completion reviewer, the standard setup
 *   since the 2026-10-01 Opus-only ruling (the reviewer is a fresh agent).
 * - `model-retired`: a lane's own model, its reviewer, its completion
 *   reviewer, its fallback, or a team's review or judge model names a
 *   retired card (catalog.js RETIRED_MODELS), typically from a saved
 *   layout or an imported plan. The model is kept as written, never
 *   swapped; that slot's pool and role checks are skipped. This replaces
 *   the old `fable-in-work-slot` check, since Fable 5.1 is retired.
 * - `missing-critic`: no lane in the layout has role `critic`.
 * - `role-not-allowed`: a lane's own model, its reviewer's model, or
 *   its completion reviewer's model is not on that model card's
 *   `allowedRoles` list for the slot's role (a lane's own slot checks
 *   its `role`; a reviewer or completion reviewer slot always checks
 *   role `reviewer`). Never fires for a null or empty model id.
 * - `team-empty`: a team has no members.
 * - `team-reviews-own-model`: a team's review model matches a member
 *   lane's model.
 * - `team-judge-is-member`: a team's loop judge matches a member
 *   lane's model.
 * - `team-loop-half-set`: a loop has a judge but no stop condition, or
 *   a stop condition but no judge.
 * - `team-edge-unknown`: a team's handsTo or dependsOn names a team id
 *   that does not exist.
 */
export function checkLayout(layout, status) {
  const warnings = [];
  const lanes = Array.isArray(layout && layout.lanes) ? layout.lanes : [];

  if (!lanes.some((lane) => lane && lane.role === ROLES.CRITIC)) {
    warnings.push({
      slotId: null,
      code: 'missing-critic',
      message: 'No critic lane is in this layout. A plan should carry at least one attacker.',
    });
  }

  for (const lane of lanes) {
    if (!lane) continue;
    const laneId = lane.id ?? null;

    if (!pushRetiredWarning(warnings, laneId, lane.modelId, `lane ${laneId}`)) {
      pushPoolWarnings(warnings, laneId, lane.modelId, status);
      pushRoleWarning(warnings, laneId, lane.modelId, lane.role);
    }

    if (lane.modelId && FANOUT_ROLES.includes(lane.role) && isOpus(lane.modelId)) {
      warnings.push({
        slotId: laneId,
        code: 'fanout-on-opus-or-fable',
        message: `${labelFor(lane.modelId)} is assigned to a ${lane.role} slot. It spends Claude's scarce weekly pool; the routing table puts writers and researchers on GPT-6 Luna or Gemini 3.8 Flash.`,
      });
    }

    if (lane.fallback && lane.fallback.modelId) {
      pushRetiredWarning(warnings, laneId, lane.fallback.modelId, `lane ${laneId}'s fallback`);
    }

    if (lane.reviewer && lane.reviewer.modelId) {
      const reviewerSlotId = `${laneId}:reviewer`;
      if (!pushRetiredWarning(warnings, reviewerSlotId, lane.reviewer.modelId, `lane ${laneId}'s reviewer`)) {
        pushPoolWarnings(warnings, reviewerSlotId, lane.reviewer.modelId, status);
        pushRoleWarning(warnings, reviewerSlotId, lane.reviewer.modelId, ROLES.REVIEWER);
      }
    }

    if (lane.completionReviewer && lane.completionReviewer.modelId) {
      const completionSlotId = `${laneId}:completionReviewer`;
      if (!pushRetiredWarning(warnings, completionSlotId, lane.completionReviewer.modelId, `lane ${laneId}'s completion reviewer`)) {
        pushPoolWarnings(warnings, completionSlotId, lane.completionReviewer.modelId, status);
        pushRoleWarning(warnings, completionSlotId, lane.completionReviewer.modelId, ROLES.REVIEWER);
      }
    }

    const graders = [];
    if (lane.reviewer && lane.reviewer.modelId) graders.push(lane.reviewer.modelId);
    if (lane.completionReviewer && lane.completionReviewer.modelId) graders.push(lane.completionReviewer.modelId);
    // Since the 2026-10-01 ruling Opus 5.5 is the only model that can
    // coordinate, and every Claude-side review is Opus 5.5, run as a
    // fresh read-only agent that did not write the diff. The integration
    // lane (the coordinator merging other lanes' work) reviewed by Opus
    // 5.5 is therefore the standard setup, not a model grading itself.
    const integrationOnOpus = lane.role === ROLES.INTEGRATION && isOpus(lane.modelId);
    if (lane.modelId && graders.includes(lane.modelId) && !integrationOnOpus) {
      warnings.push({
        slotId: laneId,
        code: 'writer-grades-self',
        message: `Lane ${laneId} is reviewed by the same model that does the work (${labelFor(lane.modelId)}). Whoever writes should not grade their own work.`,
      });
    }
  }

  const teams = Array.isArray(layout && layout.teams) ? layout.teams : [];
  const knownTeamIds = new Set(teams.map((t) => t && t.id).filter(Boolean));
  const lanesById = new Map(lanes.filter(Boolean).map((l) => [l.id, l]));
  const hasNonIntegrationLane = lanes.some((lane) => lane && lane.role !== ROLES.INTEGRATION);

  for (const team of teams) {
    if (!team) continue;
    const teamId = team.id ?? null;
    const teamName = team.name || teamId || 'Unnamed team';

    // 1. team-empty: a team with no members
    const members = Array.isArray(team.members) ? team.members : [];
    const isEmptyLandingTeam = teamId === 'all-lanes' && !hasNonIntegrationLane;
    if (members.length === 0 && !isEmptyLandingTeam) {
      warnings.push({
        slotId: null,
        teamId,
        code: 'team-empty',
        message: `Team "${teamName}" has no members. Every team should contain at least one lane.`,
      });
    }

    // model-retired: a team's review or loop judge names a retired card
    if (team.review && team.review.modelId) {
      pushRetiredWarning(warnings, null, team.review.modelId, `team "${teamName}"'s review`, { teamId });
    }
    if (team.loop && team.loop.judge && team.loop.judge.modelId) {
      pushRetiredWarning(warnings, null, team.loop.judge.modelId, `team "${teamName}"'s loop judge`, { teamId });
    }

    // 2. team-reviews-own-model: a team whose review model equals a member's model
    if (team.review && team.review.modelId) {
      const reviewModelId = team.review.modelId;
      for (const memberId of members) {
        const memberLane = lanesById.get(memberId);
        if (memberLane && memberLane.modelId && memberLane.modelId === reviewModelId) {
          warnings.push({
            slotId: null,
            teamId,
            code: 'team-reviews-own-model',
            message: `Team "${teamName}" review model (${labelFor(reviewModelId)}) matches member lane ${memberId}. Whoever writes should not review their own team.`,
          });
          break;
        }
      }
    }

    // 3. team-judge-is-member: a team whose loop judge equals a member's model
    if (team.loop && team.loop.judge && team.loop.judge.modelId) {
      const judgeModelId = team.loop.judge.modelId;
      for (const memberId of members) {
        const memberLane = lanesById.get(memberId);
        if (memberLane && memberLane.modelId && memberLane.modelId === judgeModelId) {
          warnings.push({
            slotId: null,
            teamId,
            code: 'team-judge-is-member',
            message: `Team "${teamName}" loop judge (${labelFor(judgeModelId)}) matches member lane ${memberId}. A loop judge should not be a member model.`,
          });
          break;
        }
      }
    }

    // 4. team-loop-half-set: a loop with a judge but no stop condition, or a stop condition but no judge
    const hasJudge = Boolean(team.loop && team.loop.judge && team.loop.judge.modelId);
    const hasStopOn = Boolean(
      team.loop &&
      typeof team.loop.stopOn === 'string' &&
      team.loop.stopOn.trim().length > 0 &&
      team.loop.stopOn.trim().toLowerCase() !== 'none'
    );
    if ((hasJudge && !hasStopOn) || (!hasJudge && hasStopOn)) {
      const detail = hasJudge
        ? 'a judge is set but no stop condition is specified'
        : 'a stop condition is set but no judge is specified';
      warnings.push({
        slotId: null,
        teamId,
        code: 'team-loop-half-set',
        message: `Team "${teamName}" loop policy is incomplete: ${detail}.`,
      });
    }

    // 5. team-edge-unknown: a handsTo or dependsOn naming a team id that does not exist
    if (Array.isArray(team.handsTo)) {
      for (const targetId of team.handsTo) {
        if (targetId === teamId) {
          warnings.push({
            slotId: null,
            teamId,
            code: 'team-edge-unknown',
            message: `Team "${teamName}" cannot hand to or depend on itself.`,
          });
        } else if (!knownTeamIds.has(targetId)) {
          warnings.push({
            slotId: null,
            teamId,
            code: 'team-edge-unknown',
            message: `Team "${teamName}" hands to unknown team "${targetId}".`,
          });
        }
      }
    }
    if (Array.isArray(team.dependsOn)) {
      for (const targetId of team.dependsOn) {
        if (targetId === teamId) {
          warnings.push({
            slotId: null,
            teamId,
            code: 'team-edge-unknown',
            message: `Team "${teamName}" cannot hand to or depend on itself.`,
          });
        } else if (!knownTeamIds.has(targetId)) {
          warnings.push({
            slotId: null,
            teamId,
            code: 'team-edge-unknown',
            message: `Team "${teamName}" depends on unknown team "${targetId}".`,
          });
        }
      }
    }
  }

  return warnings;
}

// ---------------------------------------------------------------------
// Track-record badges (GET /api/results)
// ---------------------------------------------------------------------

/**
 * Which `/api/results` job type a slot's role is measured against:
 * a writer builds, a reviewer and a critic review, a researcher
 * explores. The coordinator and the integration lane have no badge.
 */
export const JOB_TYPE_FOR_ROLE = Object.freeze({
  [ROLES.WRITER]: 'build',
  [ROLES.REVIEWER]: 'review',
  [ROLES.CRITIC]: 'review',
  [ROLES.RESEARCHER]: 'explore',
});

const JOB_TYPE_WORDS = Object.freeze({
  build: 'building',
  review: 'reviewing',
  explore: 'exploring',
});

/** The minimum job count before a rate is shown (plan definition). */
export const TRACK_RECORD_MIN_JOBS = 5;

const EFFORT_SUFFIX_RE = /^(.*)-(low|medium|high|xhigh|max)$/;

/**
 * Reduces one `/api/results` row to `{ name, effort }` for matching: the
 * model name lowercased, with an effort folded into the name (the usage
 * log writes Gemini as "gemini-3.8-flash-high") split back out when the
 * row's own `effort` field is empty.
 */
function rowIdentity(row, model) {
  const raw = String(row && row.model != null ? row.model : '').trim().toLowerCase();
  let effort = row && typeof row.effort === 'string' && row.effort ? row.effort.toLowerCase() : null;
  if (model.resultsModels.includes(raw)) return { name: raw, effort };
  const m = EFFORT_SUFFIX_RE.exec(raw);
  if (m && model.resultsModels.includes(m[1])) return { name: m[1], effort: effort || m[2] };
  return { name: raw, effort };
}

function formatPercent(n) {
  return `${Math.round(n)}%`;
}

function formatMinutes(n) {
  const rounded = n < 10 ? Math.round(n * 10) / 10 : Math.round(n);
  return `${rounded} min`;
}

function formatDollars(n, isUpperBound) {
  if (n > 0 && n < 0.01) return isUpperBound ? 'at most $0.01' : 'under $0.01';
  return `${isUpperBound ? 'at most ' : ''}$${n.toFixed(2)}`;
}

/**
 * The track-record badge for one model card sitting in one slot, built
 * from a GET /api/results response (the settled shape in
 * docs/PLAN-2026-10-RESULTS-TAB.md). Pure: no DOM, no network.
 *
 * Returns null (show no badge) when:
 * - `results` is missing or not the settled shape (the API is down or
 *   has not answered yet);
 * - the slot's role has no job type (coordinator, integration);
 * - the model is unknown or retired (the model-retired warning covers
 *   a retired one, and a current card never borrows an older version's
 *   numbers).
 *
 * Otherwise returns `{ state, jobType, jobs, text, title }`:
 * - `state: 'thin'` when the matching row has fewer than 5 jobs, or no
 *   row matches: text "Not enough data yet (n)".
 * - `state: 'data'`: first try % (build and explore) or problems found %
 *   (review), typical time, and dollars per finished job, "at most" when
 *   the dollar figure is an upper bound.
 *
 * Row matching: the row whose model is one of the card's exact
 * `resultsModels` names and whose effort equals the slot's effort; when
 * no row has that effort, a row for the same model whose effort was not
 * recorded is used and the text says so. Never a different effort.
 */
export function trackRecordFor(results, modelId, effort, role) {
  const groups = results && results.helperJobs && Array.isArray(results.helperJobs.groups)
    ? results.helperJobs.groups
    : null;
  if (!groups) return null;
  const jobType = JOB_TYPE_FOR_ROLE[role];
  if (!jobType) return null;
  const model = findModel(modelId);
  if (!model || model.retired) return null;

  const days = results.window && Number.isFinite(results.window.days) ? results.window.days : 30;
  const words = JOB_TYPE_WORDS[jobType];
  const group = groups.find((g) => g && g.jobType === jobType);
  const rows = group && Array.isArray(group.rows) ? group.rows : [];
  const wanted = effort ? String(effort).toLowerCase() : null;

  const mine = rows
    .map((row) => ({ row, id: rowIdentity(row, model) }))
    .filter(({ id }) => model.resultsModels.includes(id.name));
  const byJobs = (a, b) => (Number(b.row.jobs) || 0) - (Number(a.row.jobs) || 0);
  let pick = mine.filter(({ id }) => wanted && id.effort === wanted).sort(byJobs)[0] || null;
  let effortUnrecorded = false;
  if (!pick) {
    pick = mine.filter(({ id }) => id.effort === null).sort(byJobs)[0] || null;
    effortUnrecorded = Boolean(pick);
  }

  const effortWords = effortUnrecorded ? 'effort not recorded' : (wanted || 'any effort');
  const jobs = pick ? Number(pick.row.jobs) || 0 : 0;
  const title = `${model.label} ${words}, last ${days} days (${effortWords}): ${jobs} ${jobs === 1 ? 'job' : 'jobs'}`;

  if (!pick || jobs < TRACK_RECORD_MIN_JOBS || pick.row.enoughData === false) {
    return { state: 'thin', jobType, jobs, text: `Not enough data yet (${jobs})`, title };
  }

  const row = pick.row;
  const parts = [];
  if (jobType === 'review') {
    parts.push(typeof row.problemsFoundPct === 'number'
      ? `found problems ${formatPercent(row.problemsFoundPct)}`
      : 'problems found not recorded');
  } else {
    parts.push(typeof row.firstTryPct === 'number'
      ? `passed first try ${formatPercent(row.firstTryPct)}`
      : 'first try not recorded');
  }
  parts.push(typeof row.medianMinutes === 'number' ? `typically ${formatMinutes(row.medianMinutes)}` : 'time not recorded');
  if (typeof row.usdPerFinishedJob === 'number') {
    parts.push(`${formatDollars(row.usdPerFinishedJob, row.usdIsUpperBound === true)} per finished job`);
  } else {
    parts.push('cost not recorded');
  }
  if (effortUnrecorded) parts.push('effort not recorded');
  const text = parts.join(' · ');
  return { state: 'data', jobType, jobs, text: text.charAt(0).toUpperCase() + text.slice(1), title };
}
