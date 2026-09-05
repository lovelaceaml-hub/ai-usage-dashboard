// dashboard/lane-planner/rules.js
//
// Pure rule checks for the Lane Planner: pool state lookup against a
// live status.json shaped object, and the layout wide warning sweep.
// No server, no DOM, no network. Runs under plain `node` and under a
// browser ES module import equally.

import { ROLES, findModel } from './catalog.js';

/**
 * Reads one window (by key) off a provider entry from a status.json
 * shaped object and returns whether it is usable.
 *
 * A window is unknown, never a confident 0 percent, when:
 * - the key itself is null (this model has no such window at all), or
 * - the provider entry is missing from `status.providers`, or
 * - the provider entry has `stale: true`, or
 * - the window itself is missing from the provider's `windows` array,
 *   or
 * - the window carries `expired: true`, or
 * - the window's `utilization` is not a finite number.
 *
 * This mirrors the routing table's rule 3: "Missing, expired, or stale
 * is unknown, never 0."
 */
function resolveWindow(providerStatus, key) {
  if (key == null) {
    return { known: false, reason: 'this model has no window for this pool slot' };
  }
  if (!providerStatus) {
    return { known: false, reason: 'provider is missing from status.json' };
  }
  if (providerStatus.stale === true) {
    return { known: false, reason: 'status.json marks this provider stale' };
  }
  const windows = Array.isArray(providerStatus.windows) ? providerStatus.windows : [];
  const window = windows.find((candidate) => candidate && candidate.key === key);
  if (!window) {
    return { known: false, reason: `window "${key}" is missing from status.json` };
  }
  if (window.expired === true) {
    return { known: false, reason: `window "${key}" is expired` };
  }
  if (typeof window.utilization !== 'number' || !Number.isFinite(window.utilization)) {
    return { known: false, reason: `window "${key}" has no numeric utilization` };
  }
  return { known: true, percent: window.utilization, resetsAt: window.resetsAt ?? null };
}

/**
 * Resolves a model's pool state against a status.json shaped object.
 *
 * Returns `{ percent, resetsAt, unknown, reason }`. `percent` and
 * `resetsAt` are `null` whenever `unknown` is true; `unknown` is never
 * used to paper over a real number, and a real number is never
 * defaulted to 0 when a window cannot be read.
 *
 * Design choice, since the routing table's "worst of its two windows"
 * language does not say how to combine one known and one unknown
 * window: if at least one of the model's two windows reports a real
 * number, that worst known number is what the card shows, so a window
 * that is genuinely at 100 percent is never hidden behind an unrelated
 * stale or missing second window. Only when every window this model
 * has is unmeasurable does the whole card read as unknown. This still
 * satisfies "unknown is never zero": a missing or expired window never
 * contributes a 0 to the comparison, it is simply excluded from it.
 */
export function poolStateFor(modelId, status) {
  const model = findModel(modelId);
  if (!model) {
    return { percent: null, resetsAt: null, unknown: true, reason: `unknown model id "${modelId}"` };
  }

  const providerStatus = status && status.providers ? status.providers[model.provider] : null;
  const [primaryKey, secondaryKey] = model.poolKeys;
  const primary = resolveWindow(providerStatus, primaryKey);
  const secondary = secondaryKey == null ? null : resolveWindow(providerStatus, secondaryKey);

  const candidates = [primary, secondary].filter(Boolean);
  const known = candidates.filter((candidate) => candidate.known);

  if (known.length === 0) {
    const uniqueReasons = [...new Set(candidates.map((candidate) => candidate.reason))];
    const reason = uniqueReasons.join('; ') || 'no pool window is configured for this model';
    return { percent: null, resetsAt: null, unknown: true, reason };
  }

  const worst = known.reduce((worstSoFar, candidate) => (candidate.percent > worstSoFar.percent ? candidate : worstSoFar));
  return { percent: worst.percent, resetsAt: worst.resetsAt, unknown: false, reason: null };
}

function labelFor(modelId) {
  const model = findModel(modelId);
  return model ? model.label : modelId;
}

function isOpusOrFable(modelId) {
  return modelId === 'opus-5' || modelId === 'fable-5-1';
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
  } else if (typeof pool.percent === 'number' && pool.percent >= 100) {
    const resetText = pool.resetsAt ? `, resets ${pool.resetsAt}` : '';
    warnings.push({
      slotId,
      code: 'pool-full',
      message: `${labelFor(modelId)}'s pool is at 100 percent${resetText}.`,
    });
  }
}

const FANOUT_ROLES = Object.freeze([ROLES.WRITER, ROLES.CRITIC, ROLES.RESEARCHER]);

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
 *   (missing, expired, or stale window).
 * - `fanout-on-opus-or-fable`: Opus 5 or Fable 5.1 is assigned to a
 *   writer, critic, or researcher lane. This does not apply to a
 *   reviewer or completion reviewer slot, where Opus 5 is the ordinary
 *   default.
 * - `writer-grades-self`: a lane's own model matches its reviewer's or
 *   its completion reviewer's model.
 * - `fable-in-work-slot`: Fable 5.1 is assigned to any slot other than
 *   `layout.coordinator` or a lane whose role is `integration` or
 *   `coordinator`. This does apply to reviewer and completion reviewer
 *   slots, since Fable reviewing anything is a coordinator acting
 *   outside its lane.
 * - `missing-critic`: no lane in the layout has role `critic`.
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

    pushPoolWarnings(warnings, laneId, lane.modelId, status);

    if (lane.modelId && FANOUT_ROLES.includes(lane.role) && isOpusOrFable(lane.modelId)) {
      warnings.push({
        slotId: laneId,
        code: 'fanout-on-opus-or-fable',
        message: `${labelFor(lane.modelId)} is assigned to a ${lane.role} slot. Opus 5 and Fable should not carry fan-out work.`,
      });
    }

    if (lane.modelId === 'fable-5-1' && lane.role !== ROLES.COORDINATOR && lane.role !== ROLES.INTEGRATION) {
      warnings.push({
        slotId: laneId,
        code: 'fable-in-work-slot',
        message: `Fable 5.1 is assigned to a ${lane.role} slot. Fable is coordinator only.`,
      });
    }

    if (lane.reviewer && lane.reviewer.modelId) {
      const reviewerSlotId = `${laneId}:reviewer`;
      pushPoolWarnings(warnings, reviewerSlotId, lane.reviewer.modelId, status);
      if (lane.reviewer.modelId === 'fable-5-1') {
        warnings.push({
          slotId: reviewerSlotId,
          code: 'fable-in-work-slot',
          message: `Fable 5.1 is assigned to lane ${laneId}'s reviewer slot. Fable is coordinator only.`,
        });
      }
    }

    if (lane.completionReviewer && lane.completionReviewer.modelId) {
      const completionSlotId = `${laneId}:completionReviewer`;
      pushPoolWarnings(warnings, completionSlotId, lane.completionReviewer.modelId, status);
      if (lane.completionReviewer.modelId === 'fable-5-1') {
        warnings.push({
          slotId: completionSlotId,
          code: 'fable-in-work-slot',
          message: `Fable 5.1 is assigned to lane ${laneId}'s completion reviewer slot. Fable is coordinator only.`,
        });
      }
    }

    const graders = [];
    if (lane.reviewer && lane.reviewer.modelId) graders.push(lane.reviewer.modelId);
    if (lane.completionReviewer && lane.completionReviewer.modelId) graders.push(lane.completionReviewer.modelId);
    if (lane.modelId && graders.includes(lane.modelId)) {
      warnings.push({
        slotId: laneId,
        code: 'writer-grades-self',
        message: `Lane ${laneId} is reviewed by the same model that does the work (${labelFor(lane.modelId)}). Whoever writes should not grade their own work.`,
      });
    }
  }

  return warnings;
}
