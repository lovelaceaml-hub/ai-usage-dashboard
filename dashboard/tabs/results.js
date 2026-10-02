// @ts-check
/**
 * Results tab: how well each model and effort level does its jobs.
 *
 * Reads GET /api/results?days=7|30|90&project=<name>|all (the settled shape
 * in docs/PLAN-2026-10-RESULTS-TAB.md) and saves plan prices with
 * PUT /api/results/prices, sending the same guard headers the Lane Planner's
 * write calls send (application/json plus X-Lane-Planner: 1).
 *
 * Honesty rules shown on the page:
 * - weekly-limit shares are estimates and always carry the "about" mark;
 * - a missing measurement says "not recorded", never a guess;
 * - a rate needs 5 jobs, below that it says "not enough data yet (n)";
 * - an upper-bound dollar figure says "at most".
 *
 * app.js re-renders the active tab on every 30s status poll and on theme
 * flips. This tab keeps its own state, only refetches when its data is
 * stale, and skips repainting when nothing changed, so typed prices are
 * never wiped by the poll.
 */
import { fetchJson, formatModelName, escapeHtml, PROVIDER_LABELS } from '../lib.js';

export const DAY_CHOICES = [7, 30, 90];
export const RESULTS_URL = '/api/results';
export const PRICES_URL = '/api/results/prices';
const MIN_JOBS = 5;
const PRICE_MAX = 10000;
const STALE_MS = 5 * 60 * 1000;
const RETRY_MS = 30 * 1000;

export const JOB_TYPES = [
  { key: 'build', label: 'Building' },
  { key: 'review', label: 'Reviewing' },
  { key: 'explore', label: 'Exploring' },
  { key: 'docs', label: 'Writing docs' },
  { key: 'other', label: 'Other' },
];

export const PRICE_FIELDS = [
  { key: 'claude', label: 'Claude', hint: 'Claude Max' },
  { key: 'codex', label: 'Codex', hint: 'ChatGPT Pro' },
  { key: 'antigravity', label: 'Antigravity', hint: 'Google AI Pro' },
];

/** @typedef {{status:'loading'|'ready'|'unavailable', at:number, data:any}} Entry */

const view = {
  days: 30,
  project: 'all',
  /** @type {Map<string, Entry>} */
  entries: new Map(),
  /** @type {Record<string,string>|null} */
  priceDrafts: null,
  /** @type {{kind:'ok'|'error', text:string}|null} */
  priceMessage: null,
  saving: false,
  // Bumped on every successful price save. A results fetch that started
  // before the save carries the old number and is dropped when it lands,
  // so pre-save dollar figures never overwrite the fresh ones.
  generation: 0,
  paintSeq: 0,
  lastPaintSig: '',
  /** @type {any} */
  panel: null,
};

/** Test hook: forget everything between test cases. */
export function resetResultsTabForTests() {
  view.days = 30;
  view.project = 'all';
  view.entries = new Map();
  view.priceDrafts = null;
  view.priceMessage = null;
  view.saving = false;
  view.generation = 0;
  view.paintSeq = 0;
  view.lastPaintSig = '';
  view.panel = null;
}

function queryKey(days = view.days, project = view.project) {
  return `days=${days}&project=${encodeURIComponent(project)}`;
}

export function resultsUrl(days, project) {
  return `${RESULTS_URL}?${queryKey(days, project)}`;
}

/** True when a body has the parts this tab needs from the settled shape. */
export function looksLikeResults(data) {
  return !!data && typeof data === 'object'
    && !!data.helperJobs && Array.isArray(data.helperJobs.groups)
    && !!data.chats && Array.isArray(data.chats.rows);
}

// ---------------------------------------------------------------------
// Formatting (plain words, honest marks)
// ---------------------------------------------------------------------

const MARK_NOT_RECORDED = '<span class="rs-mark" data-mark="not-recorded">not recorded</span>';

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function formatMinutes(mins) {
  if (!isNum(mins)) return null;
  if (mins < 1) return 'under 1 min';
  if (mins < 60) return `${Math.round(mins)} min`;
  const h = Math.floor(mins / 60);
  const m = Math.round(mins - h * 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatUsd(usd) {
  if (!isNum(usd)) return null;
  if (usd > 0 && usd < 0.01) return 'under $0.01';
  if (usd >= 1000) return `$${Math.round(usd).toLocaleString('en-US')}`;
  return `$${usd.toFixed(2)}`;
}

export function formatPct(pct) {
  if (!isNum(pct)) return null;
  if (pct === 0) return '0%';
  if (pct < 0.1) return `${Number(pct.toPrecision(1))}%`;
  if (pct < 10) return `${Number(pct.toFixed(1))}%`;
  return `${Math.round(pct)}%`;
}

function aboutPct(pct) {
  const text = formatPct(pct);
  if (text == null) return MARK_NOT_RECORDED;
  return `<span class="rs-mark" data-mark="about">about</span> ${escapeHtml(text)}`;
}

function notEnough(n) {
  return `<span class="rs-mark" data-mark="not-enough">not enough data yet (${escapeHtml(String(n ?? 0))})</span>`;
}

function rateCell(row, isReview) {
  const value = isReview ? row.problemsFoundPct : row.firstTryPct;
  if (!row.enoughData || !isNum(row.jobs) || row.jobs < MIN_JOBS) return notEnough(row.jobs);
  if (!isNum(value)) return MARK_NOT_RECORDED;
  return escapeHtml(`${Math.round(value)}%`);
}

function timeCell(mins) {
  const text = formatMinutes(mins);
  return text == null ? MARK_NOT_RECORDED : escapeHtml(text);
}

function helperCostCell(row) {
  const text = formatUsd(row.usdPerFinishedJob);
  let main;
  if (text == null) {
    main = !row.tokensRecordedJobs
      ? MARK_NOT_RECORDED
      : '<span class="rs-mark" data-mark="none">no finished jobs yet</span>';
  } else if (row.usdIsUpperBound) {
    main = `<span class="rs-mark" data-mark="at-most">at most</span> ${escapeHtml(text)}`;
  } else {
    main = escapeHtml(text);
  }
  const partial = isNum(row.tokensRecordedJobs) && isNum(row.jobs)
    && row.tokensRecordedJobs > 0 && row.tokensRecordedJobs < row.jobs;
  const sub = partial
    ? `<span class="rs-sub">usage logged for ${row.tokensRecordedJobs} of ${row.jobs} jobs</span>`
    : '';
  return `${main}${sub}`;
}

function modelCell(model, effort, { showEffort }) {
  const name = `<span class="rs-model">${escapeHtml(formatModelName(model))}</span>`;
  if (!showEffort) return name;
  let eff;
  if (effort === 'all') eff = '<span class="rs-effort rs-effort--all">all efforts</span>';
  else if (effort) eff = `<span class="rs-effort">${escapeHtml(String(effort))} effort</span>`;
  else eff = '<span class="rs-effort"><span class="rs-mark" data-mark="not-recorded">effort not recorded</span></span>';
  return `${name}${eff}`;
}

function formatDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------------
// HTML builders (pure, tested directly)
// ---------------------------------------------------------------------

function headerHtml() {
  return `<div class="dash-section">
    <h2 class="dash-section__title">Results</h2>
    <p class="dash-section__desc">How well each model and effort level does its jobs: how often work passes on the first try, how long it takes, and what it costs.</p>
  </div>`;
}

function controlsHtml(data) {
  const pills = DAY_CHOICES.map((d) => {
    const active = d === view.days;
    return `<button type="button" class="hist-pill${active ? ' hist-pill--active' : ''}" data-rs-days="${d}" aria-pressed="${active}">${d} days</button>`;
  }).join('');
  const names = Array.isArray(data?.projects) ? data.projects : [];
  const visible = names.filter((p) => typeof p === 'string' && p);
  if (view.project !== 'all' && !visible.includes(view.project)) visible.unshift(view.project);
  const options = [`<option value="all"${view.project === 'all' ? ' selected' : ''}>All projects</option>`]
    .concat(visible.map((p) => `<option value="${escapeHtml(p)}"${p === view.project ? ' selected' : ''}>${escapeHtml(p)}</option>`))
    .join('');
  const from = formatDate(data?.window?.from);
  const to = formatDate(data?.window?.to);
  const span = from && to ? `<p class="dash-note rs-window">From ${escapeHtml(from)} to ${escapeHtml(to)}</p>` : '';
  return `<div class="hist-controls-bar rs-controls">
    <div class="hist-pill-group" role="group" aria-label="Time range">${pills}</div>
    <label class="rs-project">
      <span class="rs-project__label">Project</span>
      <select class="dash-select" data-rs-project aria-label="Project">${options}</select>
    </label>
  </div>${span}`;
}

/**
 * Orders a group's rows model by model: a model's "all efforts" total line
 * first, then its effort lines, models kept in the order the API sent them.
 * Exported for tests.
 */
export function orderHelperRows(rows) {
  const byModel = new Map();
  for (const r of rows || []) {
    if (!r) continue;
    const key = String(r.model ?? '');
    if (!byModel.has(key)) byModel.set(key, []);
    byModel.get(key).push(r);
  }
  const out = [];
  for (const list of byModel.values()) {
    out.push(...list.filter((r) => r.effort === 'all'), ...list.filter((r) => r.effort !== 'all'));
  }
  return out;
}

/** Jobs in a group without counting a model twice when it has an "all efforts" line. */
export function groupJobCount(rows) {
  const byModel = new Map();
  for (const r of rows || []) {
    if (!r || !isNum(r.jobs)) continue;
    const key = String(r.model ?? '');
    const slot = byModel.get(key) || { all: null, sum: 0 };
    if (r.effort === 'all') slot.all = r.jobs;
    else slot.sum += r.jobs;
    byModel.set(key, slot);
  }
  let total = 0;
  for (const slot of byModel.values()) total += slot.all != null ? slot.all : slot.sum;
  return total;
}

function helperGroupHtml(group) {
  const type = JOB_TYPES.find((t) => t.key === group.jobType) || { key: 'other', label: 'Other' };
  const isReview = type.key === 'review';
  const rows = orderHelperRows(group.rows);
  const totalJobs = groupJobCount(rows);
  const rateLabel = isReview ? 'Problems found' : 'First try';
  const body = rows.map((r) => `<tr${r.effort === 'all' ? ' class="rs-row--total"' : ''}>
      <td data-label="Model">${modelCell(r.model, r.effort, { showEffort: true })}</td>
      <td data-label="Jobs"><span class="rs-val">${escapeHtml(String(r.jobs ?? 0))}</span></td>
      <td data-label="${rateLabel}"><span class="rs-val">${rateCell(r, isReview)}</span></td>
      <td data-label="Typical time"><span class="rs-val">${timeCell(r.medianMinutes)}</span></td>
      <td data-label="Cost per finished job"><span class="rs-val">${helperCostCell(r)}</span></td>
      <td data-label="Weekly limit per job"><span class="rs-val">${aboutPct(r.weeklyPctPerJob)}</span></td>
    </tr>`).join('');
  const reviewNote = isReview
    ? '<p class="dash-note">For reviewing, finding problems is the job: a reviewer that catches a problem did its work.</p>'
    : '';
  return `<div class="rs-group" data-job-type="${escapeHtml(type.key)}">
    <h3 class="rs-group__title">${escapeHtml(type.label)} <span class="rs-group__count">${totalJobs} ${totalJobs === 1 ? 'job' : 'jobs'}</span></h3>
    ${reviewNote}
    <div class="hist-table-wrap rs-table-wrap">
      <table class="hist-table rs-table">
        <thead><tr>
          <th scope="col">Model</th><th scope="col">Jobs</th><th scope="col">${rateLabel}</th>
          <th scope="col">Typical time</th><th scope="col">Cost per finished job</th><th scope="col">Weekly limit per job</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </div>`;
}

function missingNoteHtml(helper) {
  const nr = helper.notRecorded || {};
  const parts = [];
  if (nr.tokens > 0) parts.push(`usage for ${nr.tokens} ${nr.tokens === 1 ? 'job' : 'jobs'}`);
  if (nr.effort > 0) parts.push(`effort for ${nr.effort}`);
  if (nr.duration > 0) parts.push(`time for ${nr.duration}`);
  const lines = [];
  if (parts.length) {
    lines.push(`<p class="dash-note">Some older log entries are missing details (${escapeHtml(parts.join(', '))}). Those show as "not recorded" and are never guessed.</p>`);
  }
  if (helper.skippedRows > 0) {
    const n = helper.skippedRows;
    lines.push(`<p class="dash-note">${n} log ${n === 1 ? 'entry was' : 'entries were'} left out because ${n === 1 ? 'it was' : 'they were'} incomplete, still running, or test entries.</p>`);
  }
  return lines.join('');
}

function helperSectionHtml(data) {
  const helper = data.helperJobs;
  const order = JOB_TYPES.map((t) => t.key);
  const groups = helper.groups
    .filter((g) => g && Array.isArray(g.rows) && g.rows.length)
    .sort((a, b) => {
      const ia = order.indexOf(a.jobType); const ib = order.indexOf(b.jobType);
      return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib);
    });
  const body = groups.length
    ? groups.map(helperGroupHtml).join('')
    : '<div class="dash-card"><p class="dash-note">No helper jobs in this period.</p></div>';
  return `<section class="dash-section rs-section" data-rs-section="helpers">
    <h2 class="dash-section__title">Helper jobs</h2>
    <p class="dash-section__desc">Work handed to helper agents, grouped by kind of job. "First try" means the job passed without being redone. Rates show once a model has done ${MIN_JOBS} jobs.</p>
    ${body}
    ${missingNoteHtml(helper)}
  </section>`;
}

function chatsSectionHtml(data) {
  const rows = data.chats.rows || [];
  const body = rows.length
    ? `<div class="hist-table-wrap rs-table-wrap">
      <table class="hist-table rs-table">
        <thead><tr>
          <th scope="col">Model</th><th scope="col">Chats</th><th scope="col">Typical time</th>
          <th scope="col">Cost</th><th scope="col">Weekly limit used</th>
        </tr></thead>
        <tbody>${rows.map((r) => `<tr>
          <td data-label="Model">${modelCell(r.model, null, { showEffort: false })}<span class="rs-sub">${escapeHtml(PROVIDER_LABELS[r.provider] || r.provider || '')}</span></td>
          <td data-label="Chats"><span class="rs-val">${escapeHtml(String(r.sessions ?? 0))}</span></td>
          <td data-label="Typical time"><span class="rs-val">${timeCell(r.medianMinutes)}</span></td>
          <td data-label="Cost"><span class="rs-val">${formatUsd(r.usd) == null ? MARK_NOT_RECORDED : escapeHtml(/** @type {string} */ (formatUsd(r.usd)))}</span></td>
          <td data-label="Weekly limit used"><span class="rs-val">${aboutPct(r.weeklyPct)}</span></td>
        </tr>`).join('')}</tbody>
      </table>
    </div>`
    : '<div class="dash-card"><p class="dash-note">No chats in this period.</p></div>';
  const note = data.chats.note ? `<p class="dash-note">${escapeHtml(data.chats.note)}</p>` : '';
  return `<section class="dash-section rs-section" data-rs-section="chats">
    <h2 class="dash-section__title">Everyday chats</h2>
    <p class="dash-section__desc">Your own conversations, per model: how many, how long they usually last, and what they cost. Helper runs are left out here so nothing is counted twice.</p>
    ${body}
    ${note}
  </section>`;
}

function pricesHtml(data) {
  const prices = data.prices || {};
  const fields = PRICE_FIELDS.map((f) => {
    const draft = view.priceDrafts && f.key in view.priceDrafts ? view.priceDrafts[f.key] : null;
    const value = draft != null ? draft : (isNum(prices[f.key]) ? String(prices[f.key]) : '');
    return `<label class="rs-price">
      <span class="adv-calc-label">${escapeHtml(f.label)} <span class="rs-sub rs-sub--inline">${escapeHtml(f.hint)}</span></span>
      <span class="rs-price__field">
        <span class="rs-price__unit" aria-hidden="true">$</span>
        <input class="adv-calc-input rs-price__input" type="number" inputmode="decimal" min="0" max="${PRICE_MAX}" step="0.01" name="${f.key}" data-rs-price="${f.key}" value="${escapeHtml(value)}" aria-label="${escapeHtml(f.label)} monthly price in dollars">
        <span class="rs-price__per">a month</span>
      </span>
    </label>`;
  }).join('');
  const source = prices.source === 'edited' ? 'Using the prices you saved.' : 'These are the standard prices. Change any that differ from what you pay.';
  const msg = view.priceMessage
    ? `<p class="rs-price-msg" data-kind="${view.priceMessage.kind}" role="status">${escapeHtml(view.priceMessage.text)}</p>`
    : '<p class="rs-price-msg" role="status"></p>';
  return `<section class="dash-section rs-section" data-rs-section="prices">
    <form class="dash-card rs-prices" data-rs-prices novalidate>
      <h2 class="rs-prices__title">Your plan prices</h2>
      <p class="dash-note">${escapeHtml(source)} Dollar figures split each monthly price by how much of that month's usage a job or chat used.</p>
      <p class="dash-note">Every month is priced at today's prices, including past months.</p>
      <div class="rs-prices__row">${fields}</div>
      <div class="rs-prices__actions">
        <button type="submit" class="hist-btn rs-save" data-rs-save${view.saving ? ' disabled' : ''}>${view.saving ? 'Saving&hellip;' : 'Save prices'}</button>
        ${msg}
      </div>
    </form>
  </section>`;
}

/**
 * The whole tab's markup for one state. Pure: exported for tests.
 * @param {Entry|undefined} entry
 */
export function buildResultsHtml(entry) {
  const open = '<div class="rs-root" data-results-root>';
  if (!entry || entry.status === 'unavailable') {
    if (!entry) return `${open}${headerHtml()}<p class="dash-note">Loading results&hellip;</p></div>`;
    // Keep the switches when a non-default view is unavailable, so the way
    // back to the default view is never lost.
    const onDefaults = view.days === 30 && view.project === 'all';
    return `${open}${headerHtml()}${onDefaults ? '' : controlsHtml(null)}<div class="empty-panel" data-rs-state="unavailable">
      <p class="empty-panel__title">Results are not available yet</p>
      <p class="empty-panel__desc">This page fills in once the dashboard's results service is running. Nothing is wrong; check back after the next update.</p>
    </div></div>`;
  }
  if (entry.status === 'loading' && !entry.data) {
    return `${open}${headerHtml()}${controlsHtml(null)}<p class="dash-note" data-rs-state="loading">Loading results&hellip;</p></div>`;
  }
  const data = entry.data;
  return `${open}${headerHtml()}${controlsHtml(data)}${helperSectionHtml(data)}${chatsSectionHtml(data)}${pricesHtml(data)}</div>`;
}

// ---------------------------------------------------------------------
// Fetching, painting, events
// ---------------------------------------------------------------------

function currentEntry() {
  return view.entries.get(queryKey());
}

async function load(key, days, project) {
  const generation = view.generation;
  const previous = view.entries.get(key);
  view.entries.set(key, { status: 'loading', at: Date.now(), data: previous?.data || null });
  const result = await fetchJson(resultsUrl(days, project));
  // Prices were saved while this fetch was in flight: its dollars are stale.
  if (generation !== view.generation) return;
  const ok = result.ok && looksLikeResults(result.data);
  view.entries.set(key, ok
    ? { status: 'ready', at: Date.now(), data: result.data }
    : { status: 'unavailable', at: Date.now(), data: null });
  if (view.panel && key === queryKey()) paint(view.panel);
}

function needsFetch(entry) {
  if (!entry) return true;
  if (entry.status === 'loading') return false;
  const age = Date.now() - entry.at;
  return entry.status === 'unavailable' ? age > RETRY_MS : age > STALE_MS;
}

function paintSignature(entry) {
  return [queryKey(), entry ? entry.status : 'none', entry ? entry.at : 0,
    view.saving, view.priceMessage ? view.priceMessage.text : '', view.paintSeq].join('|');
}

function paint(panel, fromRender = false) {
  if (!panel) return;
  const entry = currentEntry();
  const sig = paintSignature(entry);
  const existing = panel.querySelector('[data-results-root]');
  // The user moved to another tab while a fetch or save was in flight: the
  // shared panel now holds that tab, so do not draw over it.
  if (!existing && !fromRender) return;
  // Nothing new: leave the page alone so a half-typed price survives the poll.
  if (existing && sig === view.lastPaintSig) return;
  panel.innerHTML = buildResultsHtml(entry);
  view.lastPaintSig = sig;
  const root = panel.querySelector('[data-results-root]');
  if (root) bindRoot(root);
}

function bindRoot(root) {
  root.addEventListener('click', (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-rs-days]') : null;
    if (!btn) return;
    const days = Number(btn.getAttribute('data-rs-days'));
    if (!DAY_CHOICES.includes(days) || days === view.days) return;
    view.days = days;
    view.priceMessage = null;
    refresh();
  });
  root.addEventListener('change', (event) => {
    const target = event.target;
    if (!target || !target.hasAttribute || !target.hasAttribute('data-rs-project')) return;
    const project = String(target.value || 'all');
    if (project === view.project) return;
    view.project = project;
    view.priceMessage = null;
    refresh();
  });
  root.addEventListener('input', (event) => {
    const target = event.target;
    const key = target && target.getAttribute ? target.getAttribute('data-rs-price') : null;
    if (!key) return;
    view.priceDrafts = { ...(view.priceDrafts || {}), [key]: String(target.value ?? '') };
  });
  root.addEventListener('submit', (event) => {
    event.preventDefault();
    savePrices(root);
  });
}

/** Reads the three price boxes; returns {values} or {error}. Exported for tests. */
export function readPriceInputs(rawByKey) {
  const values = {};
  for (const f of PRICE_FIELDS) {
    const raw = String(rawByKey[f.key] ?? '').trim();
    const n = raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > PRICE_MAX) {
      return { error: `Each price must be a number from 0 to ${PRICE_MAX.toLocaleString('en-US')} dollars. Check the ${f.label} price.` };
    }
    values[f.key] = Math.round(n * 100) / 100;
  }
  return { values };
}

async function savePrices(root) {
  if (view.saving) return;
  const raw = {};
  for (const f of PRICE_FIELDS) {
    const input = root.querySelector(`[data-rs-price="${f.key}"]`);
    raw[f.key] = view.priceDrafts && f.key in view.priceDrafts
      ? view.priceDrafts[f.key]
      : (input ? input.value : '');
  }
  const parsed = readPriceInputs(raw);
  if (parsed.error) {
    view.priceMessage = { kind: 'error', text: parsed.error };
    view.paintSeq += 1;
    paint(view.panel);
    return;
  }
  view.saving = true;
  view.priceMessage = null;
  view.paintSeq += 1;
  paint(view.panel);
  let message;
  let saved = false;
  try {
    const res = await fetch(PRICES_URL, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-lane-planner': '1' },
      body: JSON.stringify(parsed.values),
    });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (res.ok) {
      saved = true;
      view.generation += 1;
      message = { kind: 'ok', text: 'Saved. Dollar figures now use these prices.' };
    } else if (res.status === 403) {
      message = { kind: 'error', text: "Saving prices was blocked by the dashboard's safety check. Reload the page and try again." };
    } else if (res.status === 404 || res.status === 501) {
      message = { kind: 'error', text: 'Saving prices is not available yet.' };
    } else {
      const why = body && typeof body.error === 'string' ? ` (${body.error})` : '';
      message = { kind: 'error', text: `The prices were not saved${why}. Nothing changed.` };
    }
  } catch {
    message = { kind: 'error', text: 'Could not reach the dashboard to save. Try again in a moment.' };
  }
  view.saving = false;
  view.priceMessage = message;
  view.paintSeq += 1;
  if (saved) {
    view.priceDrafts = null;
    // Prices change every dollar figure in every period, so drop all cached results.
    const keep = currentEntry();
    view.entries = new Map();
    const key = queryKey();
    if (keep && keep.data) view.entries.set(key, { status: 'ready', at: keep.at, data: keep.data });
    paint(view.panel);
    await load(key, view.days, view.project);
    return;
  }
  paint(view.panel);
}

function refresh() {
  const key = queryKey();
  const entry = view.entries.get(key);
  const promise = needsFetch(entry) ? load(key, view.days, view.project) : null;
  view.paintSeq += 1;
  paint(view.panel);
  return promise || Promise.resolve();
}

/** Tab entry point (app.js TABS). Returns the in-flight load for tests. */
export function renderResults(panel) {
  const switched = view.panel !== panel || !panel.querySelector('[data-results-root]');
  view.panel = panel;
  if (switched) view.lastPaintSig = '';
  const key = queryKey();
  const promise = needsFetch(view.entries.get(key)) ? load(key, view.days, view.project) : null;
  paint(panel, true);
  return promise || Promise.resolve();
}
