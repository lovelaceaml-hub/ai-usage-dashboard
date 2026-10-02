// @ts-check
/**
 * collector/results/compute.js
 *
 * Builds the GET /api/results response from the orchestrator ledger (helper
 * jobs) and the dashboard database (everyday chats). Pure apart from the
 * database reads; the caller supplies the ledger text, the prices and the
 * clock, so tests can pin every input.
 *
 * Definitions follow docs/PLAN-2026-10-RESULTS-TAB.md "Settled interfaces",
 * as amended by the coordinator's Lane 0 rulings R1 to R11 and the review
 * corrections C1 to C6 (2026-10-02):
 *
 * R1  Weighted usage per ledger row is (uncached input + output*4) * weight,
 *     the database's formula with cache reads excluded, never total_tokens.
 *     Claude rows already exclude cache reads from input_tokens. Codex input
 *     includes cached tokens, so cached_input_tokens is subtracted. Gemini
 *     (agy) input excludes cache reads: a Gemini row whose total equals
 *     input + output is taken as already uncached (C4). Any row whose total
 *     equals input + cached + output is cache-exclusive. Rows with no
 *     input/output breakdown count as "tokens not recorded". A provider's
 *     helper share of a month is clamped to 100 percent (usdClamped).
 * C2  Claude helper tokens in the ledger are inflated, so a Claude helper's
 *     usage comes from its own subagent events in the database, found through
 *     session_subagents. When every subagent of the parent session is a logged
 *     helper, the session's subagent usage is split among them in proportion
 *     to their ledger figures. When the session also has unlogged subagents,
 *     each helper gets at most its ledger figure and its dollars are an upper
 *     bound. With no database match the ledger figure is used, also flagged
 *     as an upper bound.
 * R2  Chats subtract exactly the subagent usage attributed to helpers above
 *     (never whole parent sessions). Codex helper sessions are excluded by id.
 * C3  Codex resumes on one thread report cumulative tokens, so each Codex row
 *     on a thread counts only what it adds over the thread's earlier rows (in
 *     time order, never below zero). Within one job that equals the largest
 *     row; across attempts it stops the same tokens counting twice. When the
 *     thread is a database session (codex exec), that session's own usage is
 *     used instead, shared among the thread's rows. Durations still add up.
 *     Helper usage known only from the ledger is added to the month's
 *     database total, so helpers plus chats never exceed the plan price.
 * C1  The current month's price is prorated by the share of the month gone.
 * R3  Weekly % uses a per-provider budget from that provider's own window
 *     (claude seven_day, codex primary): weighted use since the window start
 *     (resets_at minus 7 days) over current utilization; null under 10
 *     percent used or when the latest reading's reset time has passed (C6).
 * R4  Gemini dollars per job divide by jobs with recorded tokens.
 * R5  Legacy role names, "reviewer", "hygiene", outcome "ok", blank attempt.
 * R6  A job is one (family, attempt); its final row decides the outcome. A
 *     resume of the same attempt is not rework.
 * R7  Gemini effort comes from the model id; each model also gets an "all"
 *     row summing its efforts.
 * R10 The project filter applies to helper jobs only.
 * R11 Months are local calendar months; every month uses today's prices.
 */

import { readLedgerText, providerForModel } from './ledger.js';
import { makeProjectDisplay } from './privacy.js';
import { CHATS_NOTE, MIN_JOBS_FOR_RATE } from './defaults.js';

const JOB_TYPE_ORDER = ['build', 'review', 'explore', 'docs', 'other'];
const WEEK_MS = 7 * 86400000;
const WEEKLY_MIN_UTILIZATION = 10;
const WEEKLY_WINDOW = { claude: 'seven_day', codex: 'primary' };
const AGENT_ID_RE = /^a[0-9a-f]{16}$/;
const CODEX_THREAD_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Model weight by case-insensitive substring match against config.modelWeights,
 * the same rule as collector/lib/rollups.js. `assumed` is true when the
 * provider has no weights at all (the weight then defaults to 1.0).
 * @param {any} config
 * @param {string} provider claude | codex | antigravity | unknown
 * @param {string} model
 * @returns {{weight: number, assumed: boolean}}
 */
export function modelWeight(config, provider, model) {
  const key = provider === 'antigravity' ? 'gemini' : provider;
  const all = (config && config.modelWeights) || {};
  const weights = all[key];
  if (!weights || typeof weights !== 'object') return { weight: 1.0, assumed: true };
  const dflt = weights.default != null ? Number(weights.default) : 1.0;
  const lower = String(model || '').toLowerCase();
  for (const k of Object.keys(weights)) {
    if (k === 'default' || k === 'comment') continue;
    if (lower.includes(k.toLowerCase())) return { weight: Number(weights[k]), assumed: false };
  }
  return { weight: dflt, assumed: false };
}

/**
 * Splits a Gemini model id that carries its effort (gemini-3.8-flash-high).
 * @param {string} model
 * @param {string|null} effort
 * @returns {{model: string, effort: string|null}}
 */
export function splitModelEffort(model, effort) {
  const m = /^(gemini-.+?)-(minimal|low|medium|high|xhigh|max)$/.exec(model);
  if (m) return { model: m[1], effort: m[2] };
  return { model, effort };
}

/**
 * @param {any} v
 * @returns {number|null}
 */
function cellNumber(v) {
  const t = String(v ?? '').trim().replace(/,/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * R1/C4 uncached weighted usage for one ledger row, or null when not recorded.
 * @param {Record<string,string>} raw  the raw CSV row
 * @param {string} provider
 * @param {number} weight
 * @returns {number|null}
 */
export function ledgerRowWeighted(raw, provider, weight) {
  const input = cellNumber(raw.input_tokens);
  const output = cellNumber(raw.output_tokens);
  if (input == null || output == null || input + output <= 0) return null;
  const cached = cellNumber(raw.cached_input_tokens) || 0;
  const total = cellNumber(raw.total_tokens);
  let cacheExclusive = provider === 'claude';
  if (cached > 0 && total != null) {
    if (Math.abs(input + cached + output - total) < 2) cacheExclusive = true;
    // agy (Gemini) reports input without cache reads and total = input + output.
    if (provider === 'antigravity' && Math.abs(input + output - total) < 2) cacheExclusive = true;
  }
  const uncached = cacheExclusive ? input : Math.max(0, input - cached);
  return (uncached + output * 4) * weight;
}

/**
 * Local calendar month (YYYY-MM) for an epoch ms, in the process time zone.
 * @param {number} ms
 * @returns {string}
 */
function localMonth(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * C1: share of a local calendar month that has passed at `nowMs` (1 for a
 * month already over, 0 for one not started).
 * @param {string} month YYYY-MM
 * @param {number} nowMs
 * @returns {number}
 */
export function monthElapsedFraction(month, nowMs) {
  const [y, m] = month.split('-').map(Number);
  const start = new Date(y, m - 1, 1).getTime();
  const end = new Date(y, m, 1).getTime();
  if (nowMs >= end) return 1;
  if (nowMs <= start) return 0;
  return (nowMs - start) / (end - start);
}

/**
 * @param {number[]} values
 * @returns {number|null}
 */
function median(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * @param {number|null} v
 * @param {number} digits
 * @returns {number|null}
 */
function round(v, digits) {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/**
 * @param {number} num
 * @param {number} den
 * @returns {number|null}
 */
/**
 * Dollars to the cent, but a positive amount under one cent keeps 4 decimals
 * so the page can say "under $0.01" instead of "$0.00".
 * @param {number} v
 * @returns {number}
 */
function roundUsd(v) {
  if (v > 0 && v < 0.005) return Math.max(round(v, 4), 0.0001);
  return round(v, 2);
}

function pct(num, den) {
  return den > 0 ? Math.round((100 * num) / den) : null;
}

/**
 * @param {number} i
 * @param {number} o
 * @param {number} c
 * @param {number} weight
 */
function eventWeighted(i, o, c, weight) {
  return ((Number(i) || 0) + (Number(o) || 0) * 4 + (Number(c) || 0)) * weight;
}

/**
 * Local month of a UTC hour bucket "YYYY-MM-DDTHH".
 * @param {string} hour
 */
function monthOfUtcHour(hour) {
  return localMonth(Date.parse(`${hour}:00:00Z`));
}

/**
 * Month totals of weighted use per provider from daily_rollups (local days).
 * @param {import('node:sqlite').DatabaseSync|null} db
 * @returns {Map<string, number>} key "provider|YYYY-MM"
 */
function dbMonthTotals(db) {
  /** @type {Map<string, number>} */
  const out = new Map();
  if (!db) return out;
  try {
    const rows = db.prepare(
      `SELECT provider, substr(day, 1, 7) AS month, SUM(weighted) AS w
         FROM daily_rollups GROUP BY provider, month`
    ).all();
    for (const r of rows) out.set(`${r.provider}|${r.month}`, Number(r.w) || 0);
  } catch {
    // no rollups yet
  }
  return out;
}

/**
 * R3 per-provider weekly budget in weighted tokens, or null when the window
 * is unknown, stale (its reset time has passed) or under 10 percent used.
 * @param {import('node:sqlite').DatabaseSync|null} db
 * @param {any} config
 * @param {'claude'|'codex'} provider
 * @param {number} nowMs
 * @returns {number|null}
 */
export function weeklyBudget(db, config, provider, nowMs) {
  if (!db) return null;
  try {
    const snap = db.prepare(
      `SELECT utilization, resets_at FROM limit_snapshots
        WHERE provider = ? AND window_key = ?
        ORDER BY captured_at DESC, id DESC LIMIT 1`
    ).get(provider, WEEKLY_WINDOW[provider]);
    if (!snap) return null;
    const util = Number(snap.utilization);
    if (!(util >= WEEKLY_MIN_UTILIZATION)) return null;
    const resetsMs = Date.parse(String(snap.resets_at || ''));
    if (!Number.isFinite(resetsMs) || resetsMs <= nowMs) return null;
    const rows = db.prepare(
      `SELECT model, SUM(input) AS i, SUM(output) AS o, SUM(cache_creation) AS c
         FROM usage_events WHERE provider = ? AND ts >= ? AND ts <= ? GROUP BY model`
    ).all(provider, new Date(resetsMs - WEEK_MS).toISOString(), new Date(nowMs).toISOString());
    let used = 0;
    for (const r of rows) used += eventWeighted(r.i, r.o, r.c, modelWeight(config, provider, String(r.model)).weight);
    if (!(used > 0)) return null;
    return used / (util / 100);
  } catch {
    return null;
  }
}

/**
 * Pulls the 17-character Claude agent id out of a session_subagents agent_id
 * ("agent-a1b2c3d4e5f6a7b8c.jsonl").
 * @param {string} agentId
 * @returns {string|null}
 */
function agentKey(agentId) {
  const m = /a[0-9a-f]{16}/.exec(String(agentId || ''));
  return m ? m[0] : null;
}

/**
 * @typedef {object} AgentUsage
 * @property {Map<string, number>} byMonth weighted per local month
 * @property {boolean} upperBound          the split is not exact (C2)
 */

/**
 * C2: database usage for every logged Claude helper (ledger agent thread)
 * whose parent session is known, plus how much of each parent session's
 * subagent usage that accounts for.
 * @param {import('node:sqlite').DatabaseSync|null} db
 * @param {any} config
 * @param {import('./ledger.js').LedgerJob[]} keptAll
 * @returns {{ agents: Map<string, AgentUsage>, sessionAttributed: Map<string, {attributed: number, total: number}> }}
 */
function claudeAgentUsage(db, config, keptAll) {
  /** @type {Map<string, AgentUsage>} */
  const agents = new Map();
  /** @type {Map<string, {attributed: number, total: number}>} */
  const sessionAttributed = new Map();
  if (!db) return { agents, sessionAttributed };

  // Ledger figure per Claude agent thread (only used for proportions and caps).
  /** @type {Map<string, number|null>} */
  const ledgerByAgent = new Map();
  for (const r of keptAll) {
    if (!AGENT_ID_RE.test(r.threadId) || providerForModel(r.model) !== 'claude') continue;
    const w = ledgerRowWeighted(r.raw, 'claude', modelWeight(config, 'claude', r.model).weight);
    const prev = ledgerByAgent.has(r.threadId) ? ledgerByAgent.get(r.threadId) : 0;
    ledgerByAgent.set(r.threadId, prev == null || w == null ? null : prev + w);
  }
  if (ledgerByAgent.size === 0) return { agents, sessionAttributed };

  /** @type {Map<string, string[]>} */
  const sessionAgents = new Map();
  try {
    for (const r of db.prepare(`SELECT session_id, agent_id FROM session_subagents`).all()) {
      const k = agentKey(String(r.agent_id));
      if (!k) continue;
      const sid = String(r.session_id);
      if (!sessionAgents.has(sid)) sessionAgents.set(sid, []);
      /** @type {string[]} */ (sessionAgents.get(sid)).push(k);
    }
  } catch {
    return { agents, sessionAttributed };
  }
  const sessions = [...sessionAgents].filter(([, list]) => list.some((a) => ledgerByAgent.has(a)));
  if (sessions.length === 0) return { agents, sessionAttributed };

  /** @type {Map<string, Map<string, number>>} session -> month -> weighted */
  const subUsage = new Map();
  const ids = sessions.map(([sid]) => sid);
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = db.prepare(
      `SELECT session_id, model, substr(ts, 1, 13) AS h, SUM(input) AS i, SUM(output) AS o, SUM(cache_creation) AS c
         FROM usage_events
        WHERE +provider = 'claude' AND is_subagent = 1 AND session_id IN (${chunk.map(() => '?').join(',')})
        GROUP BY session_id, model, h`
    ).all(...chunk);
    for (const r of rows) {
      const sid = String(r.session_id);
      const w = eventWeighted(r.i, r.o, r.c, modelWeight(config, 'claude', String(r.model)).weight);
      if (!subUsage.has(sid)) subUsage.set(sid, new Map());
      const m = /** @type {Map<string, number>} */ (subUsage.get(sid));
      const month = monthOfUtcHour(String(r.h));
      m.set(month, (m.get(month) || 0) + w);
    }
  }

  for (const [sid, list] of sessions) {
    const months = subUsage.get(sid);
    if (!months) continue;
    const total = [...months.values()].reduce((s, v) => s + v, 0);
    if (!(total > 0)) continue;
    const unique = [...new Set(list)];
    const mapped = unique.filter((a) => ledgerByAgent.has(a));
    const allMapped = mapped.length === unique.length;
    const figures = mapped.map((a) => ledgerByAgent.get(a));
    const known = figures.every((f) => f != null && f > 0);
    const figSum = known ? figures.reduce((s, f) => s + /** @type {number} */ (f), 0) : 0;
    let attributed = 0;
    mapped.forEach((a, idx) => {
      let share;
      let amount;
      if (allMapped) {
        share = known ? /** @type {number} */ (figures[idx]) / figSum : 1 / mapped.length;
        amount = total * share;
      } else {
        const fig = figures[idx];
        if (fig == null || !known) return; // no reliable figure: not recorded
        amount = Math.min(fig, total * (fig / figSum));
      }
      /** @type {Map<string, number>} */
      const byMonth = new Map();
      for (const [month, w] of months) byMonth.set(month, (w / total) * amount);
      agents.set(a, { byMonth, upperBound: !allMapped });
      attributed += amount;
    });
    sessionAttributed.set(sid, { attributed: Math.min(attributed, total), total });
  }
  return { agents, sessionAttributed };
}

/**
 * @typedef {object} CodexUsage
 * @property {Map<number, number>} deltas  C3: what each threaded row adds over earlier rows on its thread
 * @property {Map<number, Array<{provider: string, month: string, weighted: number}>>} dbParts  database usage per row, when its thread is a database session
 */

/**
 * Codex helper usage. A `codex exec` helper's thread id is its database
 * session id, so when the session exists its own usage events are used and
 * shared among the thread's ledger rows in proportion to what each row adds
 * (C3; evenly when no row has tokens). Otherwise each row counts only what it
 * adds over the earlier rows on its thread.
 * @param {import('node:sqlite').DatabaseSync|null} db
 * @param {any} config
 * @param {import('./ledger.js').LedgerJob[]} keptAll
 * @returns {CodexUsage}
 */
function codexHelperUsage(db, config, keptAll) {
  /** @type {Map<string, import('./ledger.js').LedgerJob[]>} */
  const byThread = new Map();
  for (const r of keptAll) {
    // Real Codex thread ids only; placeholders such as "fresh" are not threads.
    if (!CODEX_THREAD_RE.test(r.threadId) || providerForModel(r.model) !== 'codex') continue;
    if (!byThread.has(r.threadId)) byThread.set(r.threadId, []);
    /** @type {any[]} */ (byThread.get(r.threadId)).push(r);
  }
  /** @type {Map<number, number>} */
  const deltas = new Map();
  for (const list of byThread.values()) {
    list.sort((a, b) => a.ts - b.ts || a.index - b.index);
    let seen = 0;
    for (const r of list) {
      const w = ledgerRowWeighted(r.raw, 'codex', modelWeight(config, 'codex', r.model).weight);
      if (w == null) continue;
      deltas.set(r.index, Math.max(0, w - seen));
      seen = Math.max(seen, w);
    }
  }

  /** @type {Map<number, Array<{provider: string, month: string, weighted: number}>>} */
  const dbParts = new Map();
  if (!db || byThread.size === 0) return { deltas, dbParts };
  /** @type {Map<string, Map<string, number>>} */
  const usage = new Map();
  const ids = [...byThread.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    // "+provider" keeps SQLite on the session index.
    const rows = db.prepare(
      `SELECT session_id, model, substr(ts, 1, 13) AS h, SUM(input) AS i, SUM(output) AS o, SUM(cache_creation) AS c
         FROM usage_events
        WHERE +provider = 'codex' AND session_id IN (${chunk.map(() => '?').join(',')})
        GROUP BY session_id, model, h`
    ).all(...chunk);
    for (const r of rows) {
      const sid = String(r.session_id);
      const w = eventWeighted(r.i, r.o, r.c, modelWeight(config, 'codex', String(r.model)).weight);
      if (!usage.has(sid)) usage.set(sid, new Map());
      const m = /** @type {Map<string, number>} */ (usage.get(sid));
      const month = monthOfUtcHour(String(r.h));
      m.set(month, (m.get(month) || 0) + w);
    }
  }
  for (const [thread, list] of byThread) {
    const months = usage.get(thread);
    if (!months) continue;
    const sum = list.reduce((t, r) => t + (deltas.get(r.index) || 0), 0);
    for (const r of list) {
      const share = sum > 0 ? (deltas.get(r.index) || 0) / sum : 1 / list.length;
      dbParts.set(r.index, [...months].map(([month, w]) => ({ provider: 'codex', month, weighted: w * share })));
    }
  }
  return { deltas, dbParts };
}

/**
 * @typedef {object} Unit  one helper job: a (family, attempt)
 * @property {string} family
 * @property {number} attempt
 * @property {string} jobType
 * @property {string} provider
 * @property {string} model
 * @property {string|null} effort
 * @property {'pass'|'fail'|'blocked'} outcome
 * @property {number|null} durationS
 * @property {number|null} weighted
 * @property {boolean} weightAssumed
 * @property {boolean} upperBound
 * @property {Array<{provider: string, month: string, weighted: number, ledgerOnly?: boolean}>} parts
 * @property {string} project
 */

/**
 * Groups deduped kept ledger rows into jobs (R6), with token usage per C2/C3.
 * @param {import('./ledger.js').LedgerJob[]} rows
 * @param {any} config
 * @param {Map<string, AgentUsage>} agents
 * @param {Map<string, number>} agentRowCounts  rows per Claude agent thread
 * @param {CodexUsage} codex                    Codex helper usage (C3)
 * @returns {Unit[]}
 */
function buildUnits(rows, config, agents, agentRowCounts, codex) {
  /** @type {Map<string, Array<any>>} */
  const byKey = new Map();
  for (const r of rows) {
    const key = `${r.family}\u0000${r.attempt}`;
    if (!byKey.has(key)) byKey.set(key, []);
    /** @type {any[]} */ (byKey.get(key)).push(r);
  }
  /** @type {Unit[]} */
  const units = [];
  for (const list of byKey.values()) {
    list.sort((a, b) => a.ts - b.ts || a.index - b.index);
    const final = list[list.length - 1];
    const split = splitModelEffort(final.model, final.effort);
    let duration = 0;
    let haveDuration = false;
    let weightAssumed = false;
    let upperBound = false;
    /** @type {Array<{provider: string, month: string, weighted: number, ledgerOnly?: boolean}>} */
    const parts = [];
    for (const r of list) {
      if (r.durationS != null) {
        duration += r.durationS;
        haveDuration = true;
      }
      const rp = providerForModel(r.model);
      if (rp === 'claude' && agents.has(r.threadId)) {
        const usage = /** @type {AgentUsage} */ (agents.get(r.threadId));
        const n = agentRowCounts.get(r.threadId) || 1;
        for (const [month, w] of usage.byMonth) parts.push({ provider: 'claude', month, weighted: w / n });
        if (usage.upperBound) upperBound = true;
        continue;
      }
      if (rp === 'codex' && codex.dbParts.has(r.index)) {
        for (const part of /** @type {any[]} */ (codex.dbParts.get(r.index))) parts.push(part);
        continue;
      }
      const { weight, assumed } = modelWeight(config, rp, r.model);
      const w = codex.deltas.has(r.index) ? codex.deltas.get(r.index) : ledgerRowWeighted(r.raw, rp, weight);
      if (w == null) continue;
      if (assumed) weightAssumed = true;
      // A Claude ledger figure with no database match is an upper bound (C2).
      if (rp === 'claude') upperBound = true;
      // Claude and Codex usage known only from the ledger is not in the
      // database month total, so it is added to that month's denominator.
      const ledgerOnly = rp === 'claude' || rp === 'codex';
      parts.push({ provider: rp, month: localMonth(r.ts), weighted: /** @type {number} */ (w), ledgerOnly });
    }
    const weighted = parts.length > 0 ? parts.reduce((s, p) => s + p.weighted, 0) : null;
    units.push({
      family: final.family,
      attempt: final.attempt,
      jobType: final.jobType,
      provider: providerForModel(final.model),
      model: split.model,
      effort: split.effort,
      outcome: final.outcome,
      durationS: haveDuration ? duration : null,
      weighted,
      weightAssumed,
      upperBound,
      parts,
      project: final.project,
    });
  }
  return units;
}

/**
 * The expensive, project-independent part of a response: database month
 * totals, weekly budgets, Claude helper usage, every helper job and chats.
 * Depends on the window (days), the ledger, the prices and the clock, never
 * on the project filter, so the API caches it per days value.
 * @param {object} p
 * @param {import('node:sqlite').DatabaseSync|null} p.db
 * @param {any} p.config
 * @param {import('./ledger.js').LedgerJob[]} p.allRows
 * @param {{claude:number, codex:number, antigravity:number}} p.prices
 * @param {number} p.fromMs
 * @param {number} p.nowMs
 */
export function computeShared({ db, config, allRows, prices, fromMs, nowMs }) {
  const keptAll = allRows.filter((r) => r.skipReason == null);
  const dbTotals = dbMonthTotals(db);
  const { agents, sessionAttributed } = claudeAgentUsage(db, config, keptAll);
  /** @type {Map<string, number>} */
  const agentRowCounts = new Map();
  for (const r of keptAll) {
    if (agents.has(r.threadId)) agentRowCounts.set(r.threadId, (agentRowCounts.get(r.threadId) || 0) + 1);
  }

  const codex = codexHelperUsage(db, config, keptAll);

  // Every job in the whole ledger (all projects) feeds the month shares, so a
  // project filter never changes what one job costs.
  const allUnits = buildUnits(keptAll, config, agents, agentRowCounts, codex);
  /** @type {Map<string, number>} */
  const helperMonth = new Map();
  /** @type {Map<string, number>} helper usage the database does not hold */
  const ledgerOnlyMonth = new Map();
  for (const u of allUnits) {
    for (const part of u.parts) {
      const key = `${part.provider}|${part.month}`;
      helperMonth.set(key, (helperMonth.get(key) || 0) + part.weighted);
      if (part.ledgerOnly) ledgerOnlyMonth.set(key, (ledgerOnlyMonth.get(key) || 0) + part.weighted);
    }
  }
  /**
   * A provider's whole weighted use in a month: the database total plus any
   * helper usage known only from the ledger.
   * @param {string} key
   */
  const monthDenominator = (key) => (dbTotals.get(key) || 0) + (ledgerOnlyMonth.get(key) || 0);
  /** @type {Set<string>} */
  const clampedKeys = new Set();
  for (const [key, helper] of helperMonth) {
    const [provider] = key.split('|');
    if ((provider === 'claude' || provider === 'codex') && helper > monthDenominator(key)) clampedKeys.add(key);
  }
  /**
   * C1 prorated price for one provider and month.
   * @param {string} provider
   * @param {string} month
   */
  const priceFor = (provider, month) =>
    /** @type {any} */ (prices)[provider] * monthElapsedFraction(month, nowMs);
  /**
   * Dollars for one slice of helper usage.
   * @param {string} provider
   * @param {string} month
   * @param {number} weighted
   * @returns {number|null}
   */
  const helperUsd = (provider, month, weighted) => {
    const key = `${provider}|${month}`;
    const helper = helperMonth.get(key) || 0;
    if (provider === 'antigravity') return helper > 0 ? (weighted / helper) * priceFor(provider, month) : null;
    if (provider !== 'claude' && provider !== 'codex') return null;
    const denom = Math.max(monthDenominator(key), helper);
    return denom > 0 ? (weighted / denom) * priceFor(provider, month) : null;
  };

  const budgets = {
    claude: weeklyBudget(db, config, 'claude', nowMs),
    codex: weeklyBudget(db, config, 'codex', nowMs),
  };
  const chats = computeChats({ db, config, fromMs, nowMs, allRows, monthDenominator, budgets, sessionAttributed, priceFor });
  return { agents, agentRowCounts, codex, helperUsd, clampedKeys, budgets, chats, allUnits };
}

/**
 * @typedef {object} ResultsInputs
 * @property {string|null} ledgerText   null when the ledger could not be read
 * @property {{currency:string, claude:number, codex:number, antigravity:number, source:string}} prices
 * @property {import('node:sqlite').DatabaseSync|null} db
 * @property {any} config
 * @property {number} days
 * @property {string} project            'all' or a listed project name
 * @property {number} [nowMs]
 * @property {(compute: () => any) => any} [shared]  returns cached shared work, or runs `compute`
 * @property {boolean} [debug]           add per-month dollar totals (tests and checks only)
 */

/**
 * Builds the full /api/results response.
 * @param {ResultsInputs} inputs
 * @returns {{ status: number, body: any, debug?: any }}
 */
export function computeResults(inputs) {
  const { ledgerText, prices, db, config, days } = inputs;
  const nowMs = inputs.nowMs ?? Date.now();
  const fromMs = nowMs - days * 86400000;

  const parsed = ledgerText == null ? { jobs: [], malformed: 0 } : readLedgerText(ledgerText);
  const allRows = parsed.jobs;
  const keptAll = allRows.filter((r) => r.skipReason == null);
  const { display, visibleProjects } = makeProjectDisplay(keptAll);

  // Validate the project before any heavy work.
  const project = inputs.project || 'all';
  if (project !== 'all' && !visibleProjects.includes(project)) {
    return { status: 400, body: { error: 'unknown project' } };
  }

  const run = () => computeShared({ db, config, allRows, prices, fromMs, nowMs });
  const shared = inputs.shared ? inputs.shared(run) : run();
  const { agents, agentRowCounts, codex, helperUsd, clampedKeys, budgets, chats } = shared;

  const inWindow = allRows.filter((r) => r.ts >= fromMs && r.ts <= nowMs);
  const skippedInWindow = inWindow.filter((r) => r.skipReason != null).length;
  const keptWindow = inWindow.filter((r) => r.skipReason == null);
  const filtered = project === 'all' ? keptWindow : keptWindow.filter((r) => display(r.project) === project);

  const units = buildUnits(filtered, config, agents, agentRowCounts, codex);
  const notRecorded = { tokens: 0, effort: 0, duration: 0 };
  for (const u of units) {
    if (u.weighted == null) notRecorded.tokens++;
    if (u.effort == null) notRecorded.effort++;
    if (u.durationS == null) notRecorded.duration++;
  }

  /** @type {Map<string, Map<string, Unit[]>>} jobType -> "model\0effort" -> units */
  const grouped = new Map();
  const addTo = (jobType, key, u) => {
    if (!grouped.has(jobType)) grouped.set(jobType, new Map());
    const g = /** @type {Map<string, Unit[]>} */ (grouped.get(jobType));
    if (!g.has(key)) g.set(key, []);
    /** @type {Unit[]} */ (g.get(key)).push(u);
  };
  for (const u of units) {
    addTo(u.jobType, `${u.model}\u0000${u.effort ?? ''}`, u);
    addTo(u.jobType, `${u.model}\u0000\u0001all`, u);
  }

  const groups = [];
  for (const jobType of JOB_TYPE_ORDER) {
    const g = grouped.get(jobType);
    if (!g) continue;
    const rows = [];
    for (const [key, list] of g) {
      const [model, effortKey] = key.split('\u0000');
      const effort = effortKey === '\u0001all' ? 'all' : effortKey === '' ? null : effortKey;
      rows.push(summarizeRows(jobType, model, effort, list, helperUsd, clampedKeys, budgets));
    }
    rows.sort(
      (a, b) =>
        a.model.localeCompare(b.model) ||
        (a.effort === 'all' ? -1 : b.effort === 'all' ? 1 : 0) ||
        String(a.effort ?? '~').localeCompare(String(b.effort ?? '~'))
    );
    groups.push({ jobType, rows });
  }

  /** @type {{status: number, body: any, debug?: any}} */
  const result = {
    status: 200,
    body: {
      generatedAt: new Date(nowMs).toISOString(),
      window: { days, from: new Date(fromMs).toISOString(), to: new Date(nowMs).toISOString() },
      prices: {
        currency: 'USD',
        claude: prices.claude,
        codex: prices.codex,
        antigravity: prices.antigravity,
        source: prices.source,
        note: "Dollars for every month use today's prices; the current month's price is prorated by the share of the month gone.",
      },
      helperJobs: {
        groups,
        notRecorded,
        skippedRows: skippedInWindow + parsed.malformed,
        ledgerAvailable: ledgerText != null,
      },
      chats: { rows: chats.rows, note: chats.note },
      projects: visibleProjects,
    },
  };
  if (inputs.debug) {
    // Dollars per provider and month: every helper job in the ledger, and the
    // chats inside this window.
    /** @type {Record<string, {helpers: number, chats: number}>} */
    const months = {};
    for (const u of shared.allUnits) {
      for (const part of u.parts) {
        const v = helperUsd(part.provider, part.month, part.weighted);
        if (v == null) continue;
        const k = `${part.provider}|${part.month}`;
        months[k] = months[k] || { helpers: 0, chats: 0 };
        months[k].helpers += v;
      }
    }
    for (const [k, v] of chats.usdByMonth) {
      months[k] = months[k] || { helpers: 0, chats: 0 };
      months[k].chats += v;
    }
    result.debug = { months };
  }
  return result;
}

/**
 * One output row for a group of jobs.
 * @param {string} jobType
 * @param {string} model
 * @param {string|null} effort
 * @param {Unit[]} list
 * @param {(provider: string, month: string, weighted: number) => number|null} helperUsd
 * @param {Set<string>} clampedKeys
 * @param {{claude: number|null, codex: number|null}} budgets
 */
function summarizeRows(jobType, model, effort, list, helperUsd, clampedKeys, budgets) {
  const jobs = list.length;
  const families = new Set(list.map((u) => u.family));
  const isReview = jobType === 'review';

  let firstTryPct = null;
  let reworkPct = null;
  let problemsFoundPct = null;
  if (isReview) {
    const decided = list.filter((u) => u.outcome === 'pass' || u.outcome === 'fail');
    problemsFoundPct = pct(decided.filter((u) => u.outcome === 'fail').length, decided.length);
  } else {
    /** @type {Map<string, Unit[]>} */
    const byFamily = new Map();
    for (const u of list) {
      if (!byFamily.has(u.family)) byFamily.set(u.family, []);
      /** @type {Unit[]} */ (byFamily.get(u.family)).push(u);
    }
    let firstDen = 0;
    let firstPass = 0;
    let rework = 0;
    for (const fam of byFamily.values()) {
      const first = fam.find((u) => u.attempt === 1);
      if (first) {
        firstDen++;
        if (first.outcome === 'pass') firstPass++;
      }
      if (fam.some((u) => u.attempt >= 2)) rework++;
    }
    firstTryPct = pct(firstPass, firstDen);
    reworkPct = pct(rework, byFamily.size);
  }

  const durations = list.filter((u) => u.durationS != null).map((u) => /** @type {number} */ (u.durationS) / 60);
  const withTokens = list.filter((u) => u.weighted != null);
  const weightedTokens = Math.round(withTokens.reduce((s, u) => s + /** @type {number} */ (u.weighted), 0));

  const provider = list[0].provider;
  let usd = 0;
  let haveUsd = false;
  let usdClamped = false;
  for (const u of withTokens) {
    for (const part of u.parts) {
      const v = helperUsd(part.provider, part.month, part.weighted);
      if (v != null) {
        usd += v;
        haveUsd = true;
      }
      if (clampedKeys.has(`${part.provider}|${part.month}`)) usdClamped = true;
    }
  }
  // Dollars are only known for jobs with recorded tokens, so the divisor
  // counts only those: finished jobs (a pass; for a review, any verdict) for
  // Claude and Codex, and every job with tokens for Gemini (ruling R4).
  const finished = isReview
    ? withTokens.filter((u) => u.outcome === 'pass' || u.outcome === 'fail').length
    : withTokens.filter((u) => u.outcome === 'pass').length;
  const usdDen = provider === 'antigravity' ? withTokens.length : finished;
  const usdPerFinishedJob = haveUsd && usdDen > 0 ? roundUsd(usd / usdDen) : null;

  const budget = provider === 'claude' || provider === 'codex' ? budgets[provider] : null;
  const weeklyPctPerJob =
    budget && withTokens.length > 0 ? round(((weightedTokens / withTokens.length) / budget) * 100, 2) : null;

  return {
    model,
    effort,
    jobs,
    families: families.size,
    firstTryPct,
    reworkPct,
    problemsFoundPct,
    medianMinutes: round(median(durations), 1),
    weightedTokens,
    tokensRecordedJobs: withTokens.length,
    usdPerFinishedJob,
    usdIsUpperBound: provider === 'antigravity' || withTokens.some((u) => u.upperBound),
    usdClamped,
    weeklyPctPerJob,
    weightAssumed: list.some((u) => u.weightAssumed),
    enoughData: jobs >= MIN_JOBS_FOR_RATE,
  };
}

/**
 * Everyday chats: Claude and Codex sessions with usage in the window, minus
 * helper usage already counted under helper jobs (R2, C2). Covers every
 * project.
 * @param {object} p
 * @param {import('node:sqlite').DatabaseSync|null} p.db
 * @param {any} p.config
 * @param {number} p.fromMs
 * @param {number} p.nowMs
 * @param {any[]} p.allRows  every deduped ledger row
 * @param {(key: string) => number} p.monthDenominator
 * @param {{claude: number|null, codex: number|null}} p.budgets
 * @param {Map<string, {attributed: number, total: number}>} p.sessionAttributed
 * @param {(provider: string, month: string) => number} p.priceFor
 */
function computeChats({ db, config, fromMs, nowMs, allRows, monthDenominator, budgets, sessionAttributed, priceFor }) {
  const note = `${CHATS_NOTE} Chats always cover every project; the project filter applies to helper jobs only.`;
  /** @type {Map<string, number>} */
  const usdByMonth = new Map();
  if (!db) return { rows: [], note, usdByMonth };

  const threadIds = new Set(allRows.map((r) => r.threadId).filter(Boolean));
  // Grouped by UTC hour so the SQL stays cheap; the local month is worked out
  // here (whole-hour time zones map each UTC hour to one local month).
  // idx_events_results holds these columns in this GROUP BY order, so SQLite
  // streams it without a table lookup or sort (about 0.1 s for 90 days
  // instead of several seconds); the planner does not choose it unaided.
  const events = db.prepare(
    `SELECT provider, session_id, model, is_subagent, substr(ts, 1, 13) AS h,
            SUM(input) AS i, SUM(output) AS o, SUM(cache_creation) AS c
       FROM usage_events INDEXED BY idx_events_results
      WHERE provider IN ('claude', 'codex') AND ts >= ? AND ts <= ?
      GROUP BY provider, session_id, model, is_subagent, h`
  ).all(new Date(fromMs).toISOString(), new Date(nowMs).toISOString());

  /** @type {Map<string, {provider: string, main: Array<{model:string, month:string, w:number}>, sub: Array<{model:string, month:string, w:number}>}>} */
  const sessions = new Map();
  /** @type {Map<string, string>} */
  const monthCache = new Map();
  for (const e of events) {
    const provider = String(e.provider);
    const sid = String(e.session_id);
    if (threadIds.has(sid)) continue; // a codex exec helper run (or a helper's own session)
    const w = eventWeighted(e.i, e.o, e.c, modelWeight(config, provider, String(e.model)).weight);
    const h = String(e.h);
    let month = monthCache.get(h);
    if (!month) {
      month = monthOfUtcHour(h);
      monthCache.set(h, month);
    }
    if (!sessions.has(sid)) sessions.set(sid, { provider, main: [], sub: [] });
    const s = /** @type {any} */ (sessions.get(sid));
    (Number(e.is_subagent) ? s.sub : s.main).push({ model: String(e.model), month, w });
  }

  /** @type {Map<string, {provider:string, model:string, sessions:number, durations:number[], weighted:number, usd:number}>} */
  const out = new Map();
  // Session lengths in one query (sessions that ended inside the window).
  /** @type {Map<string, number>} */
  const minutesBySession = new Map();
  for (const d of db.prepare(
    `SELECT session_id, started_at, ended_at FROM sessions
      WHERE provider IN ('claude', 'codex') AND ended_at >= ?`
  ).all(new Date(fromMs).toISOString())) {
    const mins = (Date.parse(String(d.ended_at)) - Date.parse(String(d.started_at))) / 60000;
    if (Number.isFinite(mins) && mins >= 0) minutesBySession.set(String(d.session_id), mins);
  }
  for (const [sid, s] of sessions) {
    // Keep only the subagent usage not attributed to a logged helper.
    let keepFraction = 1;
    const attr = sessionAttributed.get(sid);
    if (s.provider === 'claude' && attr && attr.total > 0) {
      keepFraction = Math.max(0, attr.total - attr.attributed) / attr.total;
    }
    const parts = [...s.main, ...s.sub.map((x) => ({ ...x, w: x.w * keepFraction }))];
    const total = parts.reduce((t, x) => t + x.w, 0);
    if (s.main.length === 0 && total <= 0) continue; // nothing left but logged helpers
    /** @type {Map<string, number>} */
    const byModel = new Map();
    for (const x of parts) byModel.set(x.model, (byModel.get(x.model) || 0) + x.w);
    let model = '';
    let best = -1;
    for (const [m, w] of byModel) {
      if (w > best) {
        best = w;
        model = m;
      }
    }
    let usd = 0;
    for (const x of parts) {
      const key = `${s.provider}|${x.month}`;
      const den = monthDenominator(key);
      if (den > 0) {
        const v = (x.w / den) * priceFor(s.provider, x.month);
        usd += v;
        usdByMonth.set(key, (usdByMonth.get(key) || 0) + v);
      }
    }
    const key = `${s.provider}\u0000${model}`;
    if (!out.has(key)) out.set(key, { provider: s.provider, model, sessions: 0, durations: [], weighted: 0, usd: 0 });
    const row = /** @type {any} */ (out.get(key));
    row.sessions++;
    row.weighted += total;
    row.usd += usd;
    const mins = minutesBySession.get(sid);
    if (mins != null) row.durations.push(mins);
  }

  const weeks = Math.max(1, (nowMs - fromMs) / WEEK_MS);
  const rows = [...out.values()]
    .map((r) => {
      const budget = budgets[/** @type {'claude'|'codex'} */ (r.provider)];
      return {
        provider: r.provider,
        model: r.model,
        sessions: r.sessions,
        medianMinutes: round(median(r.durations), 1),
        weightedTokens: Math.round(r.weighted),
        usd: roundUsd(r.usd),
        // Average per week of the window, so a 30 or 90 day view never reads as
        // several weeks' use against one week's limit.
        weeklyPct: budget ? round((r.weighted / weeks / budget) * 100, 2) : null,
      };
    })
    .sort((a, b) => a.provider.localeCompare(b.provider) || b.weightedTokens - a.weightedTokens);
  return { rows, note, usdByMonth };
}
