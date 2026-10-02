// @ts-check
/**
 * collector/results/compute.js
 *
 * Builds the GET /api/results response from the orchestrator ledger (helper
 * jobs) and the dashboard database (everyday chats). Pure apart from the
 * database reads; the caller supplies the ledger text, the work-project list,
 * the prices and the clock, so tests can pin every input.
 *
 * Definitions follow docs/PLAN-2026-10-RESULTS-TAB.md "Settled interfaces",
 * as amended by the coordinator's Lane 0 rulings R1 to R11 (2026-10-02):
 *
 * R1  Weighted usage per ledger row is (uncached input + output*4) * weight,
 *     the database's formula with cache reads excluded, never total_tokens.
 *     Claude rows (ledger-from-transcript.py) already exclude cache reads from
 *     input_tokens and include cache creation. Codex and Gemini report input
 *     including cached tokens, so cached_input_tokens is subtracted. A row
 *     whose total equals input + cached + output is treated as cache-exclusive
 *     whatever its provider. Rows with no input/output breakdown count as
 *     "tokens not recorded". A provider's helper share of a month is clamped
 *     to 100 percent and flagged (usdClamped).
 * R2  Claude helpers run as subagents inside a parent chat. Chats subtract
 *     only the subagent usage that maps to ledger thread ids; when every
 *     subagent of a session maps, all of that session's subagent usage is
 *     dropped, otherwise the mapped helpers' ledger usage is subtracted from
 *     it (never below zero). Codex helper sessions are excluded by exact id.
 * R3  Weekly % uses a per-provider budget from that provider's own window
 *     (claude seven_day, codex primary): weighted use since the window start
 *     (resets_at minus 7 days) over current utilization. Below 10 percent
 *     utilization the estimate is too noisy and is null.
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
import { CHATS_NOTE, HIDDEN_PROJECT_LABEL, MIN_JOBS_FOR_RATE } from './defaults.js';

const JOB_TYPE_ORDER = ['build', 'review', 'explore', 'docs', 'other'];
const WEEK_MS = 7 * 86400000;
const WEEKLY_MIN_UTILIZATION = 10;
const WEEKLY_WINDOW = { claude: 'seven_day', codex: 'primary' };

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
 * R1 uncached weighted usage for one ledger row, or null when not recorded.
 * @param {Record<string,string>} raw  the raw CSV row
 * @param {string} provider
 * @param {number} weight
 * @returns {number|null}
 */
export function ledgerRowWeighted(raw, provider, weight) {
  const num = (v) => {
    const t = String(v ?? '').trim().replace(/,/g, '');
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const input = num(raw.input_tokens);
  const output = num(raw.output_tokens);
  if (input == null || output == null || input + output <= 0) return null;
  const cached = num(raw.cached_input_tokens) || 0;
  const total = num(raw.total_tokens);
  const cacheExclusive =
    provider === 'claude' || (cached > 0 && total != null && Math.abs(input + cached + output - total) < 2);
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
function pct(num, den) {
  return den > 0 ? Math.round((100 * num) / den) : null;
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
 * Sum of (input + output*4 + cache_creation) * weight over one provider's
 * events in [fromIso, toIso], optionally limited to main-thread events.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} config
 * @param {string} provider
 * @param {string} fromIso
 * @param {string} toIso
 * @returns {number}
 */
function eventWeightedSince(db, config, provider, fromIso, toIso) {
  const rows = db.prepare(
    `SELECT model, SUM(input) AS i, SUM(output) AS o, SUM(cache_creation) AS c
       FROM usage_events WHERE provider = ? AND ts >= ? AND ts <= ? GROUP BY model`
  ).all(provider, fromIso, toIso);
  let total = 0;
  for (const r of rows) {
    const { weight } = modelWeight(config, provider, String(r.model));
    total += ((Number(r.i) || 0) + (Number(r.o) || 0) * 4 + (Number(r.c) || 0)) * weight;
  }
  return total;
}

/**
 * R3 per-provider weekly budget in weighted tokens, or null when the window
 * is unknown or under 10 percent used.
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
    if (!Number.isFinite(resetsMs)) return null;
    const startMs = resetsMs - WEEK_MS;
    const used = eventWeightedSince(db, config, provider, new Date(startMs).toISOString(), new Date(nowMs).toISOString());
    if (!(used > 0)) return null;
    return used / (util / 100);
  } catch {
    return null;
  }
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
 * @property {Array<{month: string, weighted: number}>} parts
 * @property {string} project
 */

/**
 * Groups deduped, windowed, kept ledger rows into jobs (R6).
 * @param {import('./ledger.js').LedgerJob[]} rows
 * @param {any} config
 * @returns {Unit[]}
 */
function buildUnits(rows, config) {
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
    const provider = providerForModel(final.model);
    let duration = 0;
    let haveDuration = false;
    let weighted = 0;
    let haveWeighted = false;
    let weightAssumed = false;
    /** @type {Array<{month: string, weighted: number}>} */
    const parts = [];
    for (const r of list) {
      if (r.durationS != null) {
        duration += r.durationS;
        haveDuration = true;
      }
      const rp = providerForModel(r.model);
      const { weight, assumed } = modelWeight(config, rp, r.model);
      const w = ledgerRowWeighted(r.raw, rp, weight);
      if (w != null) {
        weighted += w;
        haveWeighted = true;
        if (assumed) weightAssumed = true;
        parts.push({ month: localMonth(r.ts), weighted: w });
      }
    }
    units.push({
      family: final.family,
      attempt: final.attempt,
      jobType: final.jobType,
      provider,
      model: split.model,
      effort: split.effort,
      outcome: final.outcome,
      durationS: haveDuration ? duration : null,
      weighted: haveWeighted ? weighted : null,
      weightAssumed,
      parts,
      project: final.project,
    });
  }
  return units;
}

/**
 * @typedef {object} ResultsInputs
 * @property {string|null} ledgerText   null when the ledger could not be read
 * @property {string[]} neverProjects
 * @property {{currency:string, claude:number, codex:number, antigravity:number, source:string}} prices
 * @property {import('node:sqlite').DatabaseSync|null} db
 * @property {any} config
 * @property {number} days
 * @property {string} project            'all' or a visible project name
 * @property {number} [nowMs]
 */

/**
 * Builds the full /api/results response.
 * @param {ResultsInputs} inputs
 * @returns {{ status: number, body: any }}
 */
export function computeResults(inputs) {
  const { ledgerText, neverProjects, prices, db, config, days } = inputs;
  const nowMs = inputs.nowMs ?? Date.now();
  const fromMs = nowMs - days * 86400000;

  const parsed = ledgerText == null ? { jobs: [], malformed: 0 } : readLedgerText(ledgerText);
  const allRows = parsed.jobs;
  const keptAll = allRows.filter((r) => r.skipReason == null);

  const { display, visibleProjects, hasHidden } = makeProjectDisplay(keptAll, neverProjects);
  const projects = hasHidden ? [...visibleProjects, HIDDEN_PROJECT_LABEL] : visibleProjects;

  // Project filter: a visible project name (as listed) or "all". Work
  // projects are never filterable.
  const project = inputs.project || 'all';
  if (project !== 'all' && !visibleProjects.includes(project)) {
    return { status: 400, body: { error: 'unknown project' } };
  }

  const inWindow = allRows.filter((r) => r.ts >= fromMs && r.ts <= nowMs);
  const skippedInWindow = inWindow.filter((r) => r.skipReason != null).length;
  const keptWindow = inWindow.filter((r) => r.skipReason == null);
  const filtered = project === 'all' ? keptWindow : keptWindow.filter((r) => display(r.project) === project);

  // Month denominators.
  const dbTotals = dbMonthTotals(db);
  // Every kept ledger row in the whole ledger (all projects) feeds the
  // helper-share clamp and the Gemini denominator, so a filter never changes
  // what one job costs.
  const allUnits = buildUnits(keptAll, config);
  /** @type {Map<string, number>} */
  const helperMonth = new Map();
  for (const u of allUnits) {
    for (const p of u.parts) {
      const key = `${u.provider}|${p.month}`;
      helperMonth.set(key, (helperMonth.get(key) || 0) + p.weighted);
    }
  }
  /** @type {Set<string>} */
  const clampedKeys = new Set();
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
    if (provider === 'antigravity') {
      return helper > 0 ? (weighted / helper) * prices.antigravity : null;
    }
    if (provider !== 'claude' && provider !== 'codex') return null;
    const dbTotal = dbTotals.get(key) || 0;
    const denom = Math.max(dbTotal, helper);
    if (helper > dbTotal) clampedKeys.add(key);
    return denom > 0 ? (weighted / denom) * prices[provider] : null;
  };

  const budgets = {
    claude: weeklyBudget(db, config, 'claude', nowMs),
    codex: weeklyBudget(db, config, 'codex', nowMs),
  };

  const units = buildUnits(filtered, config);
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

  const chats = computeChats({ db, config, fromMs, nowMs, allRows, prices, dbTotals, budgets });

  return {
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
        note: "Dollars for every month use today's prices.",
      },
      helperJobs: {
        groups,
        notRecorded,
        skippedRows: skippedInWindow + parsed.malformed,
        ledgerAvailable: ledgerText != null,
      },
      chats,
      projects,
    },
  };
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
    for (const p of u.parts) {
      const v = helperUsd(u.provider, p.month, p.weighted);
      if (v != null) {
        usd += v;
        haveUsd = true;
      }
      if (clampedKeys.has(`${u.provider}|${p.month}`)) usdClamped = true;
    }
  }
  // Dollars are only known for jobs with recorded tokens, so the divisor
  // counts only those: finished jobs (a pass; for a review, any verdict) for
  // Claude and Codex, and every job with tokens for Gemini (ruling R4).
  const finished = isReview
    ? withTokens.filter((u) => u.outcome === 'pass' || u.outcome === 'fail').length
    : withTokens.filter((u) => u.outcome === 'pass').length;
  const usdDen = provider === 'antigravity' ? withTokens.length : finished;
  const usdPerFinishedJob = haveUsd && usdDen > 0 ? round(usd / usdDen, 2) : null;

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
    usdIsUpperBound: provider === 'antigravity',
    usdClamped,
    weeklyPctPerJob,
    weightAssumed: list.some((u) => u.weightAssumed),
    enoughData: jobs >= MIN_JOBS_FOR_RATE,
  };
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
 * Everyday chats: Claude and Codex sessions with usage in the window, minus
 * helper usage already counted under helper jobs (R2). Covers every project.
 * @param {object} p
 * @param {import('node:sqlite').DatabaseSync|null} p.db
 * @param {any} p.config
 * @param {number} p.fromMs
 * @param {number} p.nowMs
 * @param {any[]} p.allRows  every deduped ledger row
 * @param {{claude:number, codex:number}} p.prices
 * @param {Map<string, number>} p.dbTotals
 * @param {{claude: number|null, codex: number|null}} p.budgets
 */
function computeChats({ db, config, fromMs, nowMs, allRows, prices, dbTotals, budgets }) {
  const note = `${CHATS_NOTE} Chats always cover every project; the project filter applies to helper jobs only.`;
  if (!db) return { rows: [], note };

  const threadIds = new Set(allRows.map((r) => r.threadId).filter(Boolean));
  const fromIso = new Date(fromMs).toISOString();
  const toIso = new Date(nowMs).toISOString();

  // Helper usage per Claude agent id (window rows only, R1 formula).
  /** @type {Map<string, number>} */
  const helperByAgent = new Map();
  for (const r of allRows) {
    if (r.skipReason != null || r.ts < fromMs || r.ts > nowMs) continue;
    if (!/^a[0-9a-f]{16}$/.test(r.threadId)) continue;
    const provider = providerForModel(r.model);
    if (provider !== 'claude') continue;
    const { weight } = modelWeight(config, provider, r.model);
    const w = ledgerRowWeighted(r.raw, provider, weight);
    if (w != null) helperByAgent.set(r.threadId, (helperByAgent.get(r.threadId) || 0) + w);
  }

  /** @type {Map<string, string[]>} session -> agent keys */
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
    // table missing on an old database
  }

  const events = db.prepare(
    `SELECT provider, session_id, model, is_subagent,
            strftime('%Y-%m', ts, 'localtime') AS month,
            SUM(input) AS i, SUM(output) AS o, SUM(cache_creation) AS c
       FROM usage_events
      WHERE provider IN ('claude', 'codex') AND ts >= ? AND ts <= ?
      GROUP BY provider, session_id, model, is_subagent, month`
  ).all(fromIso, toIso);

  /** @type {Map<string, {provider: string, main: Array<{model:string, month:string, w:number}>, sub: Array<{model:string, month:string, w:number}>}>} */
  const sessions = new Map();
  for (const e of events) {
    const provider = String(e.provider);
    const sid = String(e.session_id);
    if (provider === 'codex' && threadIds.has(sid)) continue; // codex exec helper run
    if (provider === 'claude' && threadIds.has(sid)) continue;
    const { weight } = modelWeight(config, provider, String(e.model));
    const w = ((Number(e.i) || 0) + (Number(e.o) || 0) * 4 + (Number(e.c) || 0)) * weight;
    if (!sessions.has(sid)) sessions.set(sid, { provider, main: [], sub: [] });
    const s = /** @type {any} */ (sessions.get(sid));
    (Number(e.is_subagent) ? s.sub : s.main).push({ model: String(e.model), month: String(e.month), w });
  }

  /** @type {Map<string, {provider:string, model:string, sessions:number, durations:number[], weighted:number, usd:number}>} */
  const out = new Map();
  const durationStmt = db.prepare(`SELECT started_at, ended_at FROM sessions WHERE session_id = ?`);
  for (const [sid, s] of sessions) {
    // R2: keep only the subagent usage that is not a logged helper.
    let keepFraction = 1;
    if (s.provider === 'claude' && s.sub.length > 0) {
      const agents = sessionAgents.get(sid) || [];
      const mapped = agents.filter((a) => threadIds.has(a));
      const subTotal = s.sub.reduce((t, x) => t + x.w, 0);
      if (agents.length > 0 && mapped.length === agents.length) {
        keepFraction = 0;
      } else if (mapped.length > 0 && subTotal > 0) {
        const helper = mapped.reduce((t, a) => t + (helperByAgent.get(a) || 0), 0);
        keepFraction = Math.max(0, subTotal - helper) / subTotal;
      }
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
      const den = dbTotals.get(`${s.provider}|${x.month}`) || 0;
      if (den > 0) usd += (x.w / den) * prices[/** @type {'claude'|'codex'} */ (s.provider)];
    }
    const key = `${s.provider}\u0000${model}`;
    if (!out.has(key)) out.set(key, { provider: s.provider, model, sessions: 0, durations: [], weighted: 0, usd: 0 });
    const row = /** @type {any} */ (out.get(key));
    row.sessions++;
    row.weighted += total;
    row.usd += usd;
    const d = durationStmt.get(sid);
    if (d && d.started_at && d.ended_at) {
      const mins = (Date.parse(String(d.ended_at)) - Date.parse(String(d.started_at))) / 60000;
      if (Number.isFinite(mins) && mins >= 0) row.durations.push(mins);
    }
  }

  const rows = [...out.values()]
    .map((r) => {
      const budget = budgets[/** @type {'claude'|'codex'} */ (r.provider)];
      return {
        provider: r.provider,
        model: r.model,
        sessions: r.sessions,
        medianMinutes: round(median(r.durations), 1),
        weightedTokens: Math.round(r.weighted),
        usd: round(r.usd, 2),
        weeklyPct: budget ? round((r.weighted / budget) * 100, 2) : null,
      };
    })
    .sort((a, b) => a.provider.localeCompare(b.provider) || b.weightedTokens - a.weightedTokens);
  return { rows, note };
}
