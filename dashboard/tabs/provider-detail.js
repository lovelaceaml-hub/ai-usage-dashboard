// @ts-check
/**
 * Shared renderer for every per-provider tab (Claude, Codex, Antigravity, …):
 * limit gauges for every window, today's per-model breakdown, a "last 30
 * days" per-model breakdown, and a per-project table. Today's numbers come
 * straight from /api/status (today.byModel); the 30-day breakdown and the
 * project table come from /api/history daily rollups filtered to this
 * provider. All token counts here are local sums — the gauges above are the
 * only authoritative percentage. Providers with no per-request event stream
 * (Antigravity) skip the breakdown sections entirely — see `noEventStream`
 * below — since there's nothing but permanent zeros to show there.
 */
import {
  fetchJsonCached, providerChip, limitGaugeBar, modelBarList, emptyState,
  formatModelName, formatTokens, formatAgo, alertBanner, escapeHtml, PROVIDER_LABELS, PLAN_LABELS,
} from '../lib.js';

const HISTORY_DAYS = 30;

export function renderProviderTab(panel, state, provider, tabKey) {
  const label = PROVIDER_LABELS[provider] || provider;
  const status = state.status;

  if (!status && state.statusError) {
    panel.innerHTML = `<div class="empty-panel">
      <p class="empty-panel__title">Can't reach the collector</p>
      <p class="empty-panel__desc">${state.statusError} The dashboard will keep trying every 30 seconds.</p>
    </div>`;
    return;
  }
  if (!status) {
    panel.innerHTML = `<div class="empty-panel"><p class="empty-panel__title">Loading&hellip;</p></div>`;
    return;
  }

  const data = (status.providers || {})[provider];

  if (!data) {
    panel.innerHTML = `<div class="empty-panel">
      <p class="empty-panel__title">${label} isn't set up</p>
      <p class="empty-panel__desc">No data has come in for ${label} yet.</p>
    </div>`;
    return;
  }

  const planLabel = data.plan ? (PLAN_LABELS[data.plan] || data.plan) : null;
  const windows = Array.isArray(data.windows) ? data.windows : [];
  const todayByModel = (data.today && data.today.byModel) || {};

  // Antigravity has no per-request token event stream — its `today.byModel`
  // is empty forever and there's nothing meaningful in /api/history either.
  // The quota bars above are the only authoritative measure, so the
  // model/project breakdown sections are replaced with one honest note
  // instead of showing permanently-empty tables.
  const noEventStream = provider === 'antigravity';

  const gaugesHtml = windows.length
    ? windows.map((w) => limitGaugeBar({ label: w.label, pct: w.utilization, resetsAt: w.resetsAt, stale: !!data.stale, expired: !!w.expired, suspect: !!w.suspect, models: w.models })).join('')
    : emptyState('No data yet', `Haven't seen a usage reading for ${label} yet.`);

  const errorNoticeHtml = !data.ok && data.error
    ? emptyState("Couldn't check usage", `The last request failed: ${data.error}. Numbers below are the most recent we have.`)
    : '';

  // A plain-English action hint from the collector (e.g. Claude's statusline fallback
  // telling Anthony to re-run `claude` in Terminal) — warning banner if auth failed.
  const isAuthError = Boolean(data.authFailed || (data.hint && data.hint.includes('/login')));
  const hintHtml = data.hint
    ? alertBanner({ level: isAuthError ? 'warning' : 'info', label: 'Action needed', message: data.hint })
    : '';

  // Codex's 5-hour/weekly windows are account-wide (shared by every model),
  // unlike the per-model token breakdowns further down — spell that out so
  // the two don't read as the same measurement.
  const codexNoteHtml = provider === 'codex'
    ? `<p class="dash-note">The 5-hour and weekly limits above are account-wide — every Codex model you use draws from the same pool. The breakdowns below are token counts measured locally on this Mac, not a slice of those limits.</p>`
    : '';

  const todayRows = Object.entries(todayByModel).map(([model, m]) => ({
    label: formatModelName(model),
    value: (m.input || 0) + (m.output || 0),
  })).filter((r) => r.value > 0);

  const todayHtml = todayRows.length
    ? modelBarList(todayRows)
    : emptyState('No usage yet today', `${label} hasn't logged any tokens today.`);

  const creditsHtml = provider === 'antigravity' && data.credits
    ? renderAntigravityCredits(data.credits)
    : '';

  const breakdownHtml = noEventStream
    ? `${creditsHtml}${antigravityWeeklyShareHtml(data)}`
    : `<div class="dash-grid--2">
        <div class="dash-section">
          <h2 class="dash-section__title">Today by model</h2>
          <p class="dash-section__desc">Input + output tokens, measured locally.</p>
          <div class="dash-card">${todayHtml}</div>
        </div>
        <div class="dash-section">
          <h2 class="dash-section__title">Last ${HISTORY_DAYS} days by model</h2>
          <p class="dash-section__desc">Measured locally from your session history.</p>
          <div class="dash-card" id="dash-history-models-${provider}">${loadingRow()}</div>
        </div>
      </div>

      <div class="dash-section">
        <h2 class="dash-section__title">By project — last ${HISTORY_DAYS} days</h2>
        <p class="dash-section__desc">Measured locally from your session history, not an official total.</p>
        <div class="dash-card" id="dash-history-projects-${provider}">${loadingRow()}</div>
      </div>`;

  const performanceHtml = noEventStream ? '' : `<div class="dash-section">
    <h2 class="dash-section__title">Effort and speed — last ${HISTORY_DAYS} days</h2>
    <p class="dash-section__desc">Per-model turn measurements from local transcripts. Speed is generated output tokens per second; first token is time to first token. A dash means that provider did not record that measurement.</p>
    <div class="dash-card" id="dash-performance-${provider}">${loadingRow()}</div>
  </div>`;

  panel.innerHTML = `
    <div class="dash-section">
      <div class="wc-card" data-provider="${provider}"${!data.ok ? ' data-state="error"' : ''}>
        <div class="wc-card__header">
          ${providerChip(provider, { plan: planLabel, stale: !!data.stale })}
        </div>
        <div class="wc-card__body dash-stack">
          ${errorNoticeHtml}
          ${hintHtml}
          ${gaugesHtml}
          ${codexNoteHtml}
        </div>
        <div class="wc-card__footer"><span>${data.ok && !data.stale ? `Updated ${formatAgo(data.lastSuccessAt)}` : `Last successful check: ${data.lastSuccessAt ? formatAgo(data.lastSuccessAt) : 'never'}`}</span></div>
      </div>
    </div>

    ${breakdownHtml}
    ${performanceHtml}
  `;

  if (!noEventStream) loadHistorySections(panel, provider, tabKey);
}

/**
 * Antigravity's "This week by model" card. Antigravity reports no token counts, so this
 * is a share of its weekly limits, measured by sampling: the collector compares
 * consecutive weekly readings and credits each drop to the model the IDE had selected at
 * the time. That is an attribution, not a per-request measurement, and the copy says so —
 * a drop it cannot place stays visible as its own row rather than being spread around.
 * Until the collector has seen the pools move, there is nothing to show and the card
 * explains why instead of drawing an empty chart.
 */
function antigravityWeeklyShareHtml(data) {
  const rows = (Array.isArray(data.weeklyModels) ? data.weeklyModels : [])
    .filter((r) => r && Number(r.weeklyPercent) > 0)
    .map((r) => ({ label: r.model, value: Number(r.weeklyPercent) }));

  const body = rows.length
    ? modelBarList(rows, (v) => `${v >= 10 ? v.toFixed(0) : v.toFixed(1)}%`)
    : emptyState(
        'Nothing measured this week yet',
        "Antigravity doesn't report per-request token usage, so this list fills in as the collector watches the weekly limits move. It resets with each new week."
      );

  return `<div class="dash-section">
    <h2 class="dash-section__title">This week by model</h2>
    <p class="dash-section__desc">Share of Antigravity's weekly limits, credited to whichever model was selected when each drop was measured. Sampled once a minute, so treat it as an attribution rather than an exact per-request count. The quota bars above remain the authoritative measure of what's left.</p>
    <div class="dash-card">${body}</div>
  </div>`;
}

function loadingRow() {
  return `<p class="dash-note">Loading&hellip;</p>`;
}

/**
 * "Monthly credits" section for Antigravity — separate pools (prompt/flow) that reset
 * with the billing month, distinct from the 5-hour quota windows above. Reuses
 * limitGaugeBar (resetsAt null: Antigravity doesn't publish a reset date for these).
 * @param {{prompt?:{available:number,monthly:number}, flow?:{available:number,monthly:number}}} credits
 */
function renderAntigravityCredits(credits) {
  const pools = [];
  if (credits && credits.prompt) pools.push({ noun: 'prompt', label: 'Monthly prompt credits', pool: credits.prompt });
  if (credits && credits.flow) pools.push({ noun: 'flow', label: 'Monthly flow credits', pool: credits.flow });
  if (!pools.length) return '';

  const itemsHtml = pools.map(({ noun, label, pool }) => {
    const available = Number(pool.available) || 0;
    const monthly = Number(pool.monthly) || 0;
    const utilization = monthly > 0 ? Math.max(0, Math.min(100, (1 - available / monthly) * 100)) : null;
    const desc = `${available.toLocaleString('en-US')} of ${monthly.toLocaleString('en-US')} monthly ${noun} credits left. ` +
      `These pools reset with the billing month — Antigravity doesn't publish the date — and are separate from the ` +
      `5-hour and weekly quotas above. (Credit tracking may not be active on this plan.)`;
    return `<div class="dash-stack">
      ${limitGaugeBar({ label, pct: utilization, resetsAt: null })}
      <p class="dash-section__desc">${escapeHtml(desc)}</p>
    </div>`;
  }).join('');

  return `<div class="dash-section">
    <h2 class="dash-section__title">Monthly credits</h2>
    <div class="dash-card dash-stack">${itemsHtml}</div>
  </div>`;
}

async function loadHistorySections(panel, provider, tabKey) {
  const url = `/api/history?days=${HISTORY_DAYS}&provider=${provider}`;
  const performanceUrl = `/api/performance?days=${HISTORY_DAYS}&provider=${provider}`;
  const [result, performanceResult] = await Promise.all([
    fetchJsonCached(url, { ttlMs: 60000 }),
    fetchJsonCached(performanceUrl, { ttlMs: 60000 }),
  ]);
  if (!isStillActive(panel, tabKey)) return;

  const modelsEl = panel.querySelector(`#dash-history-models-${provider}`);
  const projectsEl = panel.querySelector(`#dash-history-projects-${provider}`);
  const performanceEl = panel.querySelector(`#dash-performance-${provider}`);
  if (!modelsEl || !projectsEl || !performanceEl) return;

  renderPerformance(performanceEl, provider, performanceResult);

  if (!result.ok || !result.data || !Array.isArray(result.data.daily)) {
    const msg = `<p class="dash-note">Couldn't load the last ${HISTORY_DAYS} days of history right now.</p>`;
    modelsEl.innerHTML = msg;
    projectsEl.innerHTML = msg;
    return;
  }

  const daily = result.data.daily;
  if (!daily.length) {
    modelsEl.innerHTML = `<p class="dash-note">No history yet for the last ${HISTORY_DAYS} days.</p>`;
    projectsEl.innerHTML = `<p class="dash-note">No history yet for the last ${HISTORY_DAYS} days.</p>`;
    return;
  }

  // ---- by model ----
  const byModel = new Map();
  for (const row of daily) {
    const tokens = (row.input || 0) + (row.output || 0);
    byModel.set(row.model, (byModel.get(row.model) || 0) + tokens);
  }
  const modelRows = [...byModel.entries()]
    .map(([model, value]) => ({ label: formatModelName(model), value }))
    .filter((r) => r.value > 0);
  modelsEl.innerHTML = modelRows.length ? modelBarList(modelRows) : `<p class="dash-note">No usage in this period.</p>`;

  // ---- by project ----
  const byProject = new Map(); // project -> {tokens, models:Set}
  for (const row of daily) {
    const tokens = (row.input || 0) + (row.output || 0);
    const key = row.project || '(no project)';
    if (!byProject.has(key)) byProject.set(key, { tokens: 0, models: new Set() });
    const entry = byProject.get(key);
    entry.tokens += tokens;
    if (tokens > 0) entry.models.add(row.model);
  }
  const projectRows = [...byProject.entries()]
    .map(([project, v]) => ({ project, tokens: v.tokens, models: [...v.models] }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);

  projectsEl.innerHTML = projectRows.length ? renderProjectTable(projectRows) : `<p class="dash-note">No usage in this period.</p>`;
}

function renderPerformance(container, provider, result) {
  if (!result.ok || !result.data || !result.data.providers || !result.data.providers[provider]) {
    container.innerHTML = `<p class="dash-note">Performance measurements aren't available right now.</p>`;
    return;
  }
  const models = Array.isArray(result.data.providers[provider].models)
    ? result.data.providers[provider].models
    : [];
  if (!models.length) {
    container.innerHTML = `<p class="dash-note">No turn-level performance data has been recorded for ${escapeHtml(PROVIDER_LABELS[provider] || provider)} yet.</p>`;
    return;
  }

  container.innerHTML = `<div class="perf-scroll"><div class="sr-table performance-table">
    <div class="sr-head performance-row">
      <span>Model</span><span>Turns / output</span><span>Effort used</span><span>Speed</span><span>First token</span><span>Duration</span>
    </div>
    ${models.map((row) => `<div class="sr-row performance-row">
      <span class="sr-project" title="${escapeHtml(row.label || row.model)}">${escapeHtml(row.label || row.model || 'Unknown model')}</span>
      <span class="sr-tokens performance-secondary">${Number(row.turns) || 0} / ${formatTokens(Number(row.outputTokens) || 0)}</span>
      <span class="performance-secondary">${escapeHtml(formatCountMap(row.effortCounts))}</span>
      <span class="sr-tokens">${escapeHtml(formatSpeed(row))}</span>
      <span class="sr-tokens">${formatMilliseconds(row.avgTimeToFirstTokenMs)}</span>
      <span class="sr-tokens">${formatMilliseconds(row.avgDurationMs)}</span>
    </div>`).join('')}
  </div></div>`;
}

function formatCountMap(counts) {
  if (!counts || typeof counts !== 'object') return '—';
  const entries = Object.entries(counts).sort((a, b) => Number(b[1]) - Number(a[1]));
  if (!entries.length) return '—';
  return entries.map(([key, count]) => `${key} ×${Number(count) || 0}`).join(' · ');
}

function formatRate(value) {
  return Number.isFinite(Number(value)) && Number(value) > 0
    ? `${Math.round(Number(value)).toLocaleString('en-US')} tok/s`
    : '—';
}

function formatSpeed(row) {
  const rate = formatRate(row.avgOutputTokensPerSec);
  if (rate !== '—') return rate;
  return formatCountMap(row.speedModes);
}

function formatMilliseconds(value) {
  if (!Number.isFinite(Number(value)) || Number(value) < 0) return '—';
  const ms = Number(value);
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')}s`;
  return `${(ms / 60000).toFixed(1).replace(/\.0$/, '')}m`;
}

function renderProjectTable(rows) {
  return `<div class="sr-table">
    <div class="sr-head dash-project-row">
      <span>Project</span><span>Models</span><span>Tokens</span>
    </div>
    ${rows.map((r) => `<div class="sr-row dash-project-row">
      <span class="sr-project" title="${escapeHtml(r.project)}">${escapeHtml(r.project)}</span>
      <span class="sr-models">${r.models.map((m) => `<span class="sr-model-tag">${escapeHtml(formatModelName(m))}</span>`).join('')}</span>
      <span class="sr-tokens">${formatTokens(r.tokens)}</span>
    </div>`).join('')}
  </div>`;
}

function isStillActive(panel, tabKey) {
  return panel.isConnected && (location.hash || '').replace(/^#/, '') === tabKey;
}
