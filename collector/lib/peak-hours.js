// @ts-check
/**
 * Peak-hours (time-of-day) aggregation over hourly_rollups rows: the 7x24
 * day-of-week x hour grids and the ranked "top time frames" list. Extracted
 * from http-server.js so the advisor's weekly report can name the same top
 * time frames /api/peak-hours shows — one implementation, no drift.
 */

import { historyHourly } from './db.js';

export const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const TIMEZONE =
  (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'America/Los_Angeles';

/**
 * Day-of-week (0=Sun..6=Sat) for a local YYYY-MM-DD string. Parsed from its parts
 * as a LOCAL date so the weekday matches the wall-clock day the row was bucketed
 * under (never via Date(string), which would parse as UTC midnight).
 * @param {string} dayStr
 * @returns {number} 0-6, or -1 if unparseable.
 */
function dowOfLocalDay(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayStr || ''));
  if (!m) return -1;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getDay();
}

/**
 * 12-hour clock number for an hour 0-24 (24 => 12, wrapping midnight).
 * @param {number} hour
 * @returns {number} 1-12
 */
function hour12(hour) {
  const h = ((hour % 24) + 24) % 24 % 12;
  return h === 0 ? 12 : h;
}

/**
 * "AM" / "PM" for an hour 0-24.
 * @param {number} hour
 * @returns {string}
 */
function meridiem(hour) {
  return (((hour % 24) + 24) % 24) < 12 ? 'AM' : 'PM';
}

/**
 * Human label for a contiguous heavy block on one day-of-week row.
 * A multi-hour block [start,end] inclusive reads start..end ("Sun 8-11 PM" for
 * hours 20-23); a single-hour block reads start..start+1 ("Tue 4-5 PM" for hour
 * 16) so it names a span rather than "4-4 PM". The meridiem collapses to one
 * suffix when both ends share it.
 * @param {number} dow 0-6
 * @param {number} startHour 0-23
 * @param {number} endHour 0-23 (inclusive)
 * @returns {string}
 */
function frameLabel(dow, startHour, endHour) {
  const dispEnd = endHour === startHour ? startHour + 1 : endHour;
  const sM = meridiem(startHour);
  const eM = meridiem(dispEnd);
  const day = DOW_LABELS[dow] || '?';
  if (sM === eM) {
    return `${day} ${hour12(startHour)}-${hour12(dispEnd)} ${eM}`;
  }
  return `${day} ${hour12(startHour)} ${sM}-${hour12(dispEnd)} ${eM}`;
}

/**
 * Build one provider's peak-hours block from its hourly_rollups rows.
 *   - `tokens` / `weighted`: 7x24 grids (row = day-of-week 0=Sun, col = hour 0-23)
 *   - `topFrames`: up to 5 contiguous heavy blocks, ranked by total weighted.
 *     Heavy = a cell's weighted >= 1.5x the provider's mean NONZERO weighted cell
 *     (a simple, documented heuristic: it surfaces genuine spikes and stays empty
 *     when usage is flat). Blocks are merged within a day-of-week row only (they
 *     never wrap 23->0). shareOfWeek = block weighted / totalWeighted.
 * @param {Array<Record<string, any>>} rows hourly_rollups rows for one provider.
 * @returns {{tokens:number[][], weighted:number[][], totalTokens:number,
 *   totalWeighted:number, topFrames:Array<object>}}
 */
export function buildProviderPeakHours(rows) {
  const tokens = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const weighted = Array.from({ length: 7 }, () => new Array(24).fill(0));
  let totalTokens = 0;
  let totalWeighted = 0;

  for (const r of rows) {
    const dow = dowOfLocalDay(r.day);
    const hour = Number(r.hour);
    if (dow < 0 || !(hour >= 0 && hour <= 23)) continue;
    const tk = Number(r.tokens) || 0;
    const wt = Number(r.weighted) || 0;
    tokens[dow][hour] += tk;
    weighted[dow][hour] += wt;
    totalTokens += tk;
    totalWeighted += wt;
  }

  // Threshold = 1.5x the mean of nonzero weighted cells.
  let nonzeroSum = 0;
  let nonzeroCount = 0;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      if (weighted[d][h] > 0) {
        nonzeroSum += weighted[d][h];
        nonzeroCount++;
      }
    }
  }
  const threshold = nonzeroCount > 0 ? 1.5 * (nonzeroSum / nonzeroCount) : Infinity;

  /** @type {Array<{dow:number, startHour:number, endHour:number, label:string, weighted:number, shareOfWeek:number}>} */
  const blocks = [];
  for (let d = 0; d < 7; d++) {
    let start = -1;
    let sum = 0;
    for (let h = 0; h < 24; h++) {
      const heavy = weighted[d][h] >= threshold;
      if (heavy) {
        if (start < 0) {
          start = h;
          sum = 0;
        }
        sum += weighted[d][h];
      }
      const atEnd = h === 23;
      if ((!heavy || atEnd) && start >= 0) {
        const end = heavy && atEnd ? h : h - 1;
        blocks.push({
          dow: d,
          startHour: start,
          endHour: end,
          label: frameLabel(d, start, end),
          weighted: sum,
          shareOfWeek: totalWeighted > 0 ? sum / totalWeighted : 0,
        });
        start = -1;
        sum = 0;
      }
    }
  }

  blocks.sort(
    (a, b) => b.weighted - a.weighted || a.dow - b.dow || a.startHour - b.startHour
  );

  return {
    tokens,
    weighted,
    totalTokens,
    totalWeighted,
    topFrames: blocks.slice(0, 5),
  };
}

/**
 * Build the full /api/peak-hours response for the last `days` local days.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config Parsed config.json.
 * @param {number} days Already-clamped positive integer.
 * @returns {object}
 */
export function buildPeakHours(db, config, days) {
  const enabled = Object.keys((config && config.providers) || {}).filter(
    (p) => config.providers[p] && config.providers[p].enabled
  );
  const rows = historyHourly(db, { days });

  /** @type {Record<string, Array<Record<string, any>>>} */
  const byProvider = {};
  for (const name of enabled) byProvider[name] = [];
  for (const r of rows) {
    if (byProvider[r.provider]) byProvider[r.provider].push(r);
  }

  /** @type {Record<string, object>} */
  const providers = {};
  for (const name of enabled) {
    providers[name] = buildProviderPeakHours(byProvider[name]);
  }

  return {
    days,
    timezone: TIMEZONE,
    generatedAt: new Date().toISOString(),
    providers,
    providerPeakWindows: peakWindowsFromConfig(config),
  };
}

/**
 * The configured provider peak windows, echoed to the API. Drops the "comment"
 * documentation key (the config convention used elsewhere, e.g. modelWeights) so
 * the dashboard sees only real {provider: [windows]} entries — currently `{}`
 * because Anthropic removed peak-hour throttling on 2026-05-06.
 * @param {any} config
 * @returns {Record<string, any>}
 */
export function peakWindowsFromConfig(config) {
  const src = (config && config.providerPeakWindows) || {};
  /** @type {Record<string, any>} */
  const out = {};
  for (const key of Object.keys(src)) {
    if (key === 'comment') continue;
    out[key] = src[key];
  }
  return out;
}

/**
 * Peak-hours block for one provider restricted to an exact local-day range
 * (inclusive) — used by the advisor's weekly report to name the top time
 * frames of a specific week rather than a trailing window.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} provider
 * @param {string} firstDay YYYY-MM-DD (local)
 * @param {string} lastDay  YYYY-MM-DD (local, inclusive)
 * @returns {ReturnType<typeof buildProviderPeakHours>}
 */
export function providerPeakHoursForRange(db, provider, firstDay, lastDay) {
  const rows = db
    .prepare(
      `SELECT day, hour, provider, tokens, weighted FROM hourly_rollups
         WHERE provider = ? AND day >= ? AND day <= ?
         ORDER BY day ASC, hour ASC`
    )
    .all(provider, firstDay, lastDay);
  return buildProviderPeakHours(rows);
}
