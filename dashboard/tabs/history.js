// @ts-check
/**
 * Enhanced History Tab
 * Features:
 * - Global Time Range Filter (7d, 14d, 30d, 90d, All time)
 * - Top Summary Metric Cards (Total Tokens, Peak Day, Top Model, Top Project, Avg Daily)
 * - Redesigned Usage Trends & Limits (Full-width stacked cards, no text spillover)
 * - Model & Project Breakdown Chart with toggle view
 * - Dynamic Peak Hours Heatmap (Week 7x24 view & Month Calendar view)
 * - Searchable & Expandable Session Activity & Performance Table
 * - CSV and JSON Data Export
 */
import { fetchJsonCached, formatTokens, formatDay, formatModelName, PROVIDER_LABELS, emptyState, escapeHtml as escapeValue } from '../lib.js';

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WINDOW_KEY_LABELS = {
  five_hour: '5-hour', seven_day: 'Weekly', seven_day_opus: 'Weekly Opus',
  seven_day_sonnet: 'Weekly Sonnet', seven_day_fable: 'Weekly Fable',
  seven_day_fable_5: 'Weekly Fable 5', primary: 'Weekly', secondary: 'Secondary',
  spark: 'GPT-5.3 Codex Spark limit', gemini_bucket: 'Gemini models: 5-hour limit',
  claude_gpt_bucket: 'Claude & GPT models: 5-hour limit',
};

let activeCharts = [];
let resizeHandlerInstalled = false;

// Tab State
let selectedDays = 30;
let breakdownMode = 'model'; // 'model' | 'project'
let heatmapViewMode = 'week'; // 'week' | 'month'
let selectedPeakProvider = 'claude';
let searchQuery = '';
let currentHistoryData = null;
let currentSessionsData = null;
let peakHoursResponse = null;

function installResizeHandler() {
  if (resizeHandlerInstalled) return;
  resizeHandlerInstalled = true;
  window.addEventListener('resize', () => {
    activeCharts.forEach((c) => {
      try {
        const width = c.root && c.root.parentElement ? c.root.parentElement.clientWidth : null;
        if (width) c.setSize({ width, height: 220 });
      } catch {
        // ignore torn down charts
      }
    });
  });
}

export function renderHistory(panel, state) {
  installResizeHandler();
  destroyActiveCharts();

  panel.innerHTML = `
    <!-- Top Control Bar -->
    <div class="hist-controls-bar">
      <div class="hist-pill-group" role="tablist" aria-label="Time range">
        <button class="hist-pill ${selectedDays === 7 ? 'hist-pill--active' : ''}" data-days="7">7 Days</button>
        <button class="hist-pill ${selectedDays === 14 ? 'hist-pill--active' : ''}" data-days="14">14 Days</button>
        <button class="hist-pill ${selectedDays === 30 ? 'hist-pill--active' : ''}" data-days="30">30 Days</button>
        <button class="hist-pill ${selectedDays === 90 ? 'hist-pill--active' : ''}" data-days="90">90 Days</button>
        <button class="hist-pill ${selectedDays === 365 ? 'hist-pill--active' : ''}" data-days="365">All Time</button>
      </div>
      <div class="hist-export-group">
        <button class="hist-btn" id="hist-export-csv" title="Export CSV data">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Export CSV
        </button>
        <button class="hist-btn" id="hist-export-json" title="Export JSON data">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Export JSON
        </button>
      </div>
    </div>

    <!-- Top Metric Cards -->
    <div class="hist-metrics-grid" id="hist-metrics-grid">
      <div class="hist-metric-card"><span class="hist-metric-card__title">Total Tokens</span><span class="hist-metric-card__value">&hellip;</span></div>
      <div class="hist-metric-card"><span class="hist-metric-card__title">Peak Usage Day</span><span class="hist-metric-card__value">&hellip;</span></div>
      <div class="hist-metric-card"><span class="hist-metric-card__title">Top Model</span><span class="hist-metric-card__value">&hellip;</span></div>
      <div class="hist-metric-card"><span class="hist-metric-card__title">Top Project</span><span class="hist-metric-card__value">&hellip;</span></div>
      <div class="hist-metric-card"><span class="hist-metric-card__title">Avg Daily Tokens</span><span class="hist-metric-card__value">&hellip;</span></div>
    </div>

    <!-- Usage Trends & Limits (Full Width Stacked to Prevent Text Spilling) -->
    <div class="dash-section">
      <h2 class="dash-section__title">Usage Trends & Limits</h2>
      <p class="dash-section__desc">Full-width trend views for subscription limit utilization and daily provider token usage.</p>
      <div class="dash-stack">
        <div class="ct-container">
          <div class="ct-header">
            <h3 class="ct-title">Limit % Over Time</h3>
            <span class="ct-subtitle" id="hist-snap-sub">Official rate limit percentage &middot; last ${selectedDays} days</span>
          </div>
          <div class="dash-chart-wrap" id="dash-chart-pct"></div>
        </div>
        <div class="ct-container">
          <div class="ct-header">
            <h3 class="ct-title">Daily Tokens by Provider</h3>
            <span class="ct-subtitle" id="hist-token-sub">Weighted token volume &middot; last ${selectedDays} days</span>
          </div>
          <div class="dash-chart-wrap" id="dash-chart-tokens"></div>
        </div>
      </div>
    </div>

    <!-- Detailed Breakdown View -->
    <div class="dash-section">
      <div class="dash-controls-row">
        <div>
          <h2 class="dash-section__title">Detailed Breakdown</h2>
          <p class="dash-section__desc">Daily token volume grouped by specific model or workspace project.</p>
        </div>
        <div class="hist-toggle-group">
          <button class="hist-toggle-btn ${breakdownMode === 'model' ? 'hist-toggle-btn--active' : ''}" id="hist-mode-model">By Model</button>
          <button class="hist-toggle-btn ${breakdownMode === 'project' ? 'hist-toggle-btn--active' : ''}" id="hist-mode-project">By Project</button>
        </div>
      </div>
      <div class="ct-container">
        <div class="dash-chart-wrap" id="dash-chart-breakdown"></div>
      </div>
    </div>

    <!-- Peak Hours & Heatmap (Week 7x24 vs Month Calendar View) -->
    <div class="dash-section">
      <div class="dash-controls-row">
        <div>
          <h2 class="dash-section__title">Usage Heatmap</h2>
          <p class="dash-section__desc">Visualize active usage times across weekly hours or calendar days of the month.</p>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <div class="hist-toggle-group">
            <button class="hist-toggle-btn ${heatmapViewMode === 'week' ? 'hist-toggle-btn--active' : ''}" id="hist-heat-week">Week (7x24)</button>
            <button class="hist-toggle-btn ${heatmapViewMode === 'month' ? 'hist-toggle-btn--active' : ''}" id="hist-heat-month">Month (Calendar)</button>
          </div>
          <select class="dash-select" id="dash-peak-provider" aria-label="Provider">
            <option value="claude"${selectedPeakProvider === 'claude' ? ' selected' : ''}>Claude</option>
            <option value="codex"${selectedPeakProvider === 'codex' ? ' selected' : ''}>Codex</option>
          </select>
        </div>
      </div>
      <div class="dash-card" id="dash-peak-hours"><p class="dash-note">Loading&hellip;</p></div>
    </div>

    <!-- Session Activity & Performance Table -->
    <div class="dash-section">
      <h2 class="dash-section__title">Session Activity & Performance Log</h2>
      <p class="dash-section__desc">Individual sessions with turn speeds, prompt snippets, and subagent metrics. Click a row for details.</p>
      <div class="hist-search-wrap">
        <input type="text" class="hist-search-input" id="hist-search" placeholder="Search sessions by project, provider, or model..." value="${escapeHtml(searchQuery)}">
      </div>
      <div class="hist-table-wrap" id="hist-sessions-table"><p class="dash-note" style="padding:16px;">Loading sessions&hellip;</p></div>
    </div>
  `;

  // Bind Event Listeners
  bindControls(panel);

  // Load Data
  loadAllData(panel);
}

function destroyActiveCharts() {
  activeCharts.forEach((c) => { try { c.destroy(); } catch { /* noop */ } });
  activeCharts = [];
}

function bindControls(panel) {
  // Time range pills
  panel.querySelectorAll('.hist-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const days = Number(btn.getAttribute('data-days'));
      if (days && days !== selectedDays) {
        selectedDays = days;
        renderHistory(panel, null);
      }
    });
  });

  // Breakdown toggle buttons
  const btnModel = panel.querySelector('#hist-mode-model');
  const btnProject = panel.querySelector('#hist-mode-project');
  if (btnModel && btnProject) {
    btnModel.addEventListener('click', () => {
      if (breakdownMode !== 'model') {
        breakdownMode = 'model';
        btnModel.classList.add('hist-toggle-btn--active');
        btnProject.classList.remove('hist-toggle-btn--active');
        renderBreakdownChart(panel);
      }
    });
    btnProject.addEventListener('click', () => {
      if (breakdownMode !== 'project') {
        breakdownMode = 'project';
        btnProject.classList.add('hist-toggle-btn--active');
        btnModel.classList.remove('hist-toggle-btn--active');
        renderBreakdownChart(panel);
      }
    });
  }

  // Heatmap View toggle buttons
  const btnHeatWeek = panel.querySelector('#hist-heat-week');
  const btnHeatMonth = panel.querySelector('#hist-heat-month');
  if (btnHeatWeek && btnHeatMonth) {
    btnHeatWeek.addEventListener('click', () => {
      if (heatmapViewMode !== 'week') {
        heatmapViewMode = 'week';
        btnHeatWeek.classList.add('hist-toggle-btn--active');
        btnHeatMonth.classList.remove('hist-toggle-btn--active');
        renderPeakHoursSection(panel);
      }
    });
    btnHeatMonth.addEventListener('click', () => {
      if (heatmapViewMode !== 'month') {
        heatmapViewMode = 'month';
        btnHeatMonth.classList.add('hist-toggle-btn--active');
        btnHeatWeek.classList.remove('hist-toggle-btn--active');
        renderPeakHoursSection(panel);
      }
    });
  }

  // Peak Provider dropdown
  const peakSelect = panel.querySelector('#dash-peak-provider');
  if (peakSelect) {
    peakSelect.addEventListener('change', () => {
      selectedPeakProvider = peakSelect.value;
      renderPeakHoursSection(panel);
    });
  }

  // Search input
  const searchInput = panel.querySelector('#hist-search');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      renderSessionsTable(panel);
    });
  }

  // Export buttons
  const csvBtn = panel.querySelector('#hist-export-csv');
  const jsonBtn = panel.querySelector('#hist-export-json');
  if (csvBtn) csvBtn.addEventListener('click', () => exportCSV());
  if (jsonBtn) jsonBtn.addEventListener('click', () => exportJSON());
}

async function loadAllData(panel) {
  const historyResult = await fetchJsonCached(`/api/history?days=${selectedDays}`, { ttlMs: 30000 });
  const sessionsResult = await fetchJsonCached(`/api/sessions?days=${selectedDays}&limit=200`, { ttlMs: 30000 });
  const peakResult = await fetchJsonCached(`/api/peak-hours?days=${selectedDays}`, { ttlMs: 60000 });

  if (!panel.isConnected) return;

  if (historyResult && historyResult.ok && historyResult.data) {
    currentHistoryData = historyResult.data;
    renderMetricCards(panel);
    renderPctChart(panel);
    renderTokensChart(panel);
    renderBreakdownChart(panel);
  }

  if (sessionsResult && sessionsResult.ok && sessionsResult.data) {
    currentSessionsData = sessionsResult.data.sessions || [];
    renderSessionsTable(panel);
  }

  if (peakResult && peakResult.ok && peakResult.data) {
    peakHoursResponse = peakResult;
    renderPeakHoursSection(panel);
  }
}

// ---------------------------------------------------------------------
// Top Metric Cards Computation & Rendering
// ---------------------------------------------------------------------
function renderMetricCards(panel) {
  const mount = panel.querySelector('#hist-metrics-grid');
  if (!mount || !currentHistoryData || !Array.isArray(currentHistoryData.daily)) return;

  const daily = currentHistoryData.daily;
  if (!daily.length) {
    mount.innerHTML = `<div class="dash-card"><p class="dash-note">No usage history for this period.</p></div>`;
    return;
  }

  let totalRaw = 0;
  let totalWeighted = 0;
  const dayTotals = new Map();
  const modelTotals = new Map();
  const projectTotals = new Map();

  for (const row of daily) {
    const raw = (row.input || 0) + (row.output || 0);
    const weighted = row.weighted || 0;
    totalRaw += raw;
    totalWeighted += weighted;

    dayTotals.set(row.day, (dayTotals.get(row.day) || 0) + raw);
    modelTotals.set(row.model || 'unknown', (modelTotals.get(row.model || 'unknown') || 0) + raw);
    projectTotals.set(row.project || 'default', (projectTotals.get(row.project || 'default') || 0) + raw);
  }

  // Peak day
  let peakDay = '-';
  let peakDayVal = 0;
  for (const [d, v] of dayTotals.entries()) {
    if (v > peakDayVal) { peakDayVal = v; peakDay = d; }
  }

  // Top model
  let topModel = '-';
  let topModelVal = 0;
  for (const [m, v] of modelTotals.entries()) {
    if (v > topModelVal) { topModelVal = v; topModel = m; }
  }
  const topModelPct = totalRaw > 0 ? Math.round((topModelVal / totalRaw) * 100) : 0;

  // Top project
  let topProject = '-';
  let topProjectVal = 0;
  for (const [p, v] of projectTotals.entries()) {
    if (v > topProjectVal) { topProjectVal = v; topProject = p; }
  }
  const topProjectPct = totalRaw > 0 ? Math.round((topProjectVal / totalRaw) * 100) : 0;

  const uniqueDays = Math.max(1, dayTotals.size);
  const avgDaily = Math.round(totalRaw / uniqueDays);

  mount.innerHTML = `
    <div class="hist-metric-card">
      <span class="hist-metric-card__title">Total Tokens</span>
      <span class="hist-metric-card__value">${formatTokens(totalRaw)}</span>
      <span class="hist-metric-card__sub">${formatTokens(totalWeighted)} weighted</span>
    </div>
    <div class="hist-metric-card">
      <span class="hist-metric-card__title">Peak Usage Day</span>
      <span class="hist-metric-card__value">${formatDay(peakDay)}</span>
      <span class="hist-metric-card__sub">${formatTokens(peakDayVal)} tokens</span>
    </div>
    <div class="hist-metric-card">
      <span class="hist-metric-card__title">Top Model</span>
      <span class="hist-metric-card__value" title="${escapeHtml(topModel)}">${escapeHtml(cleanModelName(topModel))}</span>
      <span class="hist-metric-card__sub">${topModelPct}% of total volume</span>
    </div>
    <div class="hist-metric-card">
      <span class="hist-metric-card__title">Top Project</span>
      <span class="hist-metric-card__value" title="${escapeHtml(topProject)}">${escapeHtml(cleanProjectName(topProject))}</span>
      <span class="hist-metric-card__sub">${topProjectPct}% of total volume</span>
    </div>
    <div class="hist-metric-card">
      <span class="hist-metric-card__title">Avg Daily Tokens</span>
      <span class="hist-metric-card__value">${formatTokens(avgDaily)}</span>
      <span class="hist-metric-card__sub">Across ${uniqueDays} active days</span>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Chart 1 — limit % over time
// ---------------------------------------------------------------------
function renderPctChart(panel) {
  const mount = panel.querySelector('#dash-chart-pct');
  if (!mount || !currentHistoryData) return;
  const snapshots = currentHistoryData.snapshots || [];
  if (!snapshots.length) {
    mount.innerHTML = `<p class="dash-note">No limit snapshots available for this timeframe.</p>`;
    return;
  }

  const groups = new Map();
  for (const s of snapshots) {
    const t = new Date(s.captured_at).getTime();
    if (Number.isNaN(t) || s.utilization == null) continue;
    const key = `${s.provider}:${s.window_key}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ t, v: s.utilization });
  }
  for (const arr of groups.values()) arr.sort((a, b) => a.t - b.t);

  const allTimes = new Set();
  for (const arr of groups.values()) for (const p of arr) allTimes.add(p.t);
  const times = [...allTimes].sort((a, b) => a - b);

  const series = [...groups.entries()].map(([key, arr]) => {
    const [provider, windowKey] = key.split(':');
    let idx = 0;
    let current = null;
    const ys = times.map((t) => {
      while (idx < arr.length && arr[idx].t <= t) { current = arr[idx].v; idx++; }
      return current;
    });
    const windowLabel = WINDOW_KEY_LABELS[windowKey] || windowKey.replace(/_/g, ' ');
    return { label: `${PROVIDER_LABELS[provider] || provider} ${windowLabel}`, ys };
  });

  buildChart(mount, { xs: times.map((t) => Math.floor(t / 1000)), series, stepped: true, percent: true });
}

// ---------------------------------------------------------------------
// Chart 2 — daily weighted tokens by provider
// ---------------------------------------------------------------------
function renderTokensChart(panel) {
  const mount = panel.querySelector('#dash-chart-tokens');
  if (!mount || !currentHistoryData) return;
  const daily = currentHistoryData.daily || [];
  if (!daily.length) {
    mount.innerHTML = `<p class="dash-note">No daily usage recorded yet.</p>`;
    return;
  }

  const byProviderDay = new Map();
  const daySet = new Set();
  for (const row of daily) {
    daySet.add(row.day);
    if (!byProviderDay.has(row.provider)) byProviderDay.set(row.provider, new Map());
    const m = byProviderDay.get(row.provider);
    m.set(row.day, (m.get(row.day) || 0) + (row.weighted || 0));
  }
  const days = [...daySet].sort();
  const xs = days.map((d) => Math.floor(localDayToDate(d).getTime() / 1000));
  const series = [...byProviderDay.entries()].map(([provider, m]) => ({
    label: PROVIDER_LABELS[provider] || provider,
    ys: days.map((d) => m.get(d) || 0),
  }));

  buildChart(mount, { xs, series, stepped: false, percent: false });
}

// ---------------------------------------------------------------------
// Chart 3 — Breakdown view (By Model or By Project)
// ---------------------------------------------------------------------
function renderBreakdownChart(panel) {
  const mount = panel.querySelector('#dash-chart-breakdown');
  if (!mount || !currentHistoryData) return;
  const daily = currentHistoryData.daily || [];
  if (!daily.length) {
    mount.innerHTML = `<p class="dash-note">No detailed breakdown data for this timeframe.</p>`;
    return;
  }

  const groupKey = breakdownMode === 'model' ? 'model' : 'project';
  const byGroupDay = new Map();
  const daySet = new Set();

  for (const row of daily) {
    const rawVal = (row.input || 0) + (row.output || 0);
    const keyName = row[groupKey] || 'other';
    daySet.add(row.day);
    if (!byGroupDay.has(keyName)) byGroupDay.set(keyName, new Map());
    const m = byGroupDay.get(keyName);
    m.set(row.day, (m.get(row.day) || 0) + rawVal);
  }

  const days = [...daySet].sort();
  const xs = days.map((d) => Math.floor(localDayToDate(d).getTime() / 1000));

  // Take top 8 groups by total volume
  const sortedGroups = [...byGroupDay.entries()].map(([keyName, m]) => {
    let tot = 0;
    for (const v of m.values()) tot += v;
    return { keyName, m, tot };
  }).sort((a, b) => b.tot - a.tot).slice(0, 8);

  const series = sortedGroups.map(({ keyName, m }) => ({
    label: breakdownMode === 'model' ? cleanModelName(keyName) : cleanProjectName(keyName),
    ys: days.map((d) => m.get(d) || 0),
  }));

  buildChart(mount, { xs, series, stepped: false, percent: false });
}

// ---------------------------------------------------------------------
// Peak Hours & Heatmap Section (Week 7x24 vs Month Calendar View)
// ---------------------------------------------------------------------
function renderPeakHoursSection(panel) {
  const mount = panel.querySelector('#dash-peak-hours');
  if (!mount) return;

  if (heatmapViewMode === 'month') {
    renderMonthHeatmap(mount);
    return;
  }

  // Week 7x24 View
  const result = peakHoursResponse;
  if (!result || !result.ok || !result.data || !result.data.providers) {
    mount.innerHTML = emptyState(
      'Peak-hours data not available',
      'No peak hour history recorded for this period yet.'
    );
    return;
  }

  const providerData = result.data.providers[selectedPeakProvider];
  if (!providerData || !Array.isArray(providerData.weighted)) {
    mount.innerHTML = emptyState(
      'No peak-hours data yet',
      `Not enough ${PROVIDER_LABELS[selectedPeakProvider] || selectedPeakProvider} history yet to build this view.`
    );
    return;
  }

  const grid = providerData.weighted;
  let max = 0;
  for (const row of grid) for (const v of row) if (v > max) max = v;

  const hourLabels = Array.from({ length: 24 }, (_, h) => {
    if (h === 0) return '12 AM';
    if (h === 6) return '6 AM';
    if (h === 12) return '12 PM';
    if (h === 18) return '6 PM';
    return '';
  });

  const cellsHtml = DOW_LABELS.map((dayLabel, dow) => {
    const row = grid[dow] || [];
    const dayCells = Array.from({ length: 24 }, (_, hour) => {
      const v = row[hour] || 0;
      const intensity = max > 0 ? (v / max).toFixed(3) : '0';
      const title = `${dayLabel} ${formatHour(hour)} — ${formatTokens(v)} weighted tokens`;
      return `<div class="ph-cell" style="--intensity:${intensity}" title="${title}"></div>`;
    }).join('');
    return `<div class="ph-day-label">${dayLabel}</div>${dayCells}`;
  }).join('');

  const topFrames = Array.isArray(providerData.topFrames) ? providerData.topFrames : [];
  const summaryHtml = topFrames.length
    ? `<p class="dash-section__desc">Your heaviest hours are ${escapeHtml(topFrames[0].label)} — about ${Math.round((topFrames[0].shareOfWeek || 0) * 100)}% of your weekly usage.</p>`
    : '';

  mount.innerHTML = `
    ${summaryHtml}
    <div class="ph-heatmap">
      <div class="ph-heatmap__grid">
        <div class="ph-heatmap__corner"></div>
        ${hourLabels.map((h) => `<div class="ph-hour-label">${h}</div>`).join('')}
        ${cellsHtml}
      </div>
      <div class="ph-legend">
        <span>less</span>
        <span class="ph-legend__ramp">
          ${[0, 0.25, 0.5, 0.75, 1].map((v) => `<span class="ph-legend__swatch" style="--intensity:${v}"></span>`).join('')}
        </span>
        <span>more</span>
      </div>
    </div>
  `;
}

function renderMonthHeatmap(container) {
  if (!currentHistoryData || !Array.isArray(currentHistoryData.daily)) {
    container.innerHTML = `<p class="dash-note">No daily usage data to render Month Calendar view.</p>`;
    return;
  }

  const daily = currentHistoryData.daily;
  const dayMap = new Map();
  let maxTokens = 0;

  for (const r of daily) {
    if (selectedPeakProvider && r.provider !== selectedPeakProvider) continue;
    const tokens = (r.input || 0) + (r.output || 0);
    const current = dayMap.get(r.day) || 0;
    const updated = current + tokens;
    dayMap.set(r.day, updated);
    if (updated > maxTokens) maxTokens = updated;
  }

  const daysList = [...dayMap.keys()].sort();
  if (!daysList.length) {
    container.innerHTML = `<p class="dash-note">No active days for ${PROVIDER_LABELS[selectedPeakProvider] || selectedPeakProvider} in the selected timeframe.</p>`;
    return;
  }

  const cellsHtml = daysList.map((dStr) => {
    const tokens = dayMap.get(dStr) || 0;
    const intensity = maxTokens > 0 ? (tokens / maxTokens).toFixed(3) : '0';
    const dt = localDayToDate(dStr);
    const dayNum = dt.getDate();
    const dow = DOW_LABELS[dt.getDay()];
    const title = `${dStr} (${dow}): ${formatTokens(tokens)} tokens`;

    return `
      <div class="ph-month-cell" style="--intensity:${intensity}" title="${title}">
        <span class="ph-month-cell__date">${dayNum}</span>
        <span class="ph-month-cell__tokens">${formatTokens(tokens)}</span>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="ph-month-wrap">
      <div class="ph-month-grid">
        ${DOW_LABELS.map((lbl) => `<div class="ph-month-header">${lbl}</div>`).join('')}
        ${cellsHtml}
      </div>
      <div class="ph-legend">
        <span>less</span>
        <span class="ph-legend__ramp">
          ${[0, 0.25, 0.5, 0.75, 1].map((v) => `<span class="ph-legend__swatch" style="--intensity:${v}"></span>`).join('')}
        </span>
        <span>more</span>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Session Activity & Performance Table
// ---------------------------------------------------------------------
function renderSessionsTable(panel) {
  const mount = panel.querySelector('#hist-sessions-table');
  if (!mount) return;
  const sessions = currentSessionsData || [];
  if (!sessions.length) {
    mount.innerHTML = `<p class="dash-note" style="padding:16px;">No sessions found for this timeframe.</p>`;
    return;
  }

  const q = searchQuery.toLowerCase().trim();
  const filtered = sessions.filter((s) => {
    if (!q) return true;
    const p = (s.project || '').toLowerCase();
    const prov = (s.provider || '').toLowerCase();
    const prompt = (s.first_prompt || '').toLowerCase();
    const modelsStr = Object.keys(s.models || {}).join(' ').toLowerCase();
    return p.includes(q) || prov.includes(q) || prompt.includes(q) || modelsStr.includes(q);
  });

  if (!filtered.length) {
    mount.innerHTML = `<p class="dash-note" style="padding:16px;">No matching sessions found for "${escapeHtml(searchQuery)}".</p>`;
    return;
  }

  const rowsHtml = filtered.map((s, idx) => {
    const providerLabel = PROVIDER_LABELS[s.provider] || s.provider;
    const projectLabel = cleanProjectName(s.project);
    const modelsList = Object.keys(s.models || {}).map(cleanModelName).join(', ') || 'Default';
    const started = s.started_at ? formatTimeAgo(s.started_at) : '-';
    const turns = s.turns || 0;
    const tokens = formatTokens(s.output || 0);
    const speed = s.avg_speed_tps ? `${s.avg_speed_tps} tps` : '-';
    const rowId = `session-row-${idx}`;
    const detailId = `session-detail-${idx}`;

    return `
      <tr class="hist-tr--expandable" id="${rowId}" data-detail="${detailId}">
        <td><strong>${escapeHtml(providerLabel)}</strong></td>
        <td>${escapeHtml(projectLabel)}</td>
        <td>${escapeHtml(modelsList)}</td>
        <td>${escapeValue(started)}</td>
        <td>${escapeValue(turns)}</td>
        <td>${escapeValue(tokens)}</td>
        <td>${escapeValue(speed)}</td>
      </tr>
      <tr id="${detailId}" style="display:none;">
        <td colspan="7" class="hist-td--detail">
          <div class="hist-detail-box">
            <div><strong>Session ID:</strong> <code>${escapeHtml(s.session_id)}</code> &middot; <strong>Tools:</strong> ${escapeValue(s.tool_calls)} &middot; <strong>Subagents:</strong> ${escapeValue(s.subagent_count)} &middot; <strong>Files Edited:</strong> ${escapeValue(s.files_edited)}</div>
            ${s.first_prompt ? `<div><strong>First Prompt:</strong></div><div class="hist-detail-box__prompt">${escapeHtml(s.first_prompt)}</div>` : ''}
            ${s.advisor ? `<div style="margin-top:4px;"><span class="adv-verdict-tag" data-verdict="${s.advisor.right_sized ? 'right-sized' : 'lighter'}">${advisorTagLabel(s.advisor)}</span> Rec: ${escapeHtml(cleanModelName(s.advisor.recommended_model))}</div>` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');

  mount.innerHTML = `
    <table class="hist-table">
      <thead>
        <tr>
          <th>Provider</th>
          <th>Project</th>
          <th>Models</th>
          <th>Started</th>
          <th>Turns</th>
          <th>Output Tokens</th>
          <th>Speed</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  `;

  // Attach expandable toggle handlers
  mount.querySelectorAll('.hist-tr--expandable').forEach((tr) => {
    tr.addEventListener('click', () => {
      const detailId = tr.getAttribute('data-detail');
      if (!detailId) return;
      const detailTr = mount.querySelector(`#${detailId}`);
      if (detailTr) {
        const isHidden = detailTr.style.display === 'none';
        detailTr.style.display = isHidden ? 'table-row' : 'none';
        tr.classList.toggle('hist-tr--expanded', isHidden);
      }
    });
  });
}

// ---------------------------------------------------------------------
// Data Export CSV / JSON
// ---------------------------------------------------------------------
function exportCSV() {
  if (!currentHistoryData || !Array.isArray(currentHistoryData.daily)) {
    alert('No history data available to export.');
    return;
  }
  const rows = currentHistoryData.daily;
  const headers = ['day', 'provider', 'model', 'project', 'input', 'output', 'cache_read', 'cache_creation', 'weighted'];
  const csvLines = [headers.join(',')];

  for (const r of rows) {
    const values = headers.map((h) => {
      const val = r[h] == null ? '' : String(r[h]);
      return `"${val.replace(/"/g, '""')}"`;
    });
    csvLines.push(values.join(','));
  }

  const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, `ai-usage-history-${selectedDays}d.csv`);
}

function exportJSON() {
  if (!currentHistoryData && !currentSessionsData) {
    alert('No history data available to export.');
    return;
  }
  const exportPayload = {
    selectedDays,
    exportedAt: new Date().toISOString(),
    daily: currentHistoryData ? currentHistoryData.daily : [],
    snapshots: currentHistoryData ? currentHistoryData.snapshots : [],
    sessions: currentSessionsData || [],
  };

  const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `ai-usage-history-${selectedDays}d.json`);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------
// Shared Helpers & uPlot Builder
// ---------------------------------------------------------------------
function buildChart(container, { xs, series, stepped, percent }) {
  if (!window.uPlot) {
    container.innerHTML = `<p class="dash-note">The chart library didn't load. Try reloading the page.</p>`;
    return;
  }
  if (!xs.length || !series.length) {
    container.innerHTML = `<p class="dash-note">Not enough data yet to draw a chart.</p>`;
    return;
  }

  const width = container.clientWidth || 560;
  const height = 220;
  const labelColor = resolveVar('--chart-label') || '#898781';
  const gridColor = resolveVar('--chart-grid') || '#e1e0d9';
  const axisColor = resolveVar('--chart-axis') || '#c3c2b7';

  const seriesOpts = [{}, ...series.map((s, i) => {
    const color = resolveVar(`--chart-series-${(i % 8) + 1}`) || '#2a78d6';
    return {
      label: s.label,
      stroke: color,
      width: 2,
      fill: percent ? undefined : hexToRgba(color, 0.12),
      points: { show: false },
      ...(stepped ? { paths: window.uPlot.paths.stepped({ align: 1 }) } : {}),
    };
  })];

  const opts = {
    width,
    height,
    class: 'ct-uplot',
    padding: [8, 8, 0, 8],
    scales: {
      x: { time: true },
      y: percent ? { range: [0, 100] } : { range: (u, min, max) => [0, Math.max(max * 1.15, 1)] },
    },
    axes: [
      { stroke: labelColor, grid: { stroke: gridColor, width: 1 }, ticks: { stroke: axisColor } },
      {
        stroke: labelColor,
        grid: { stroke: gridColor, width: 1 },
        ticks: { stroke: axisColor },
        values: (u, vals) => vals.map((v) => (percent ? `${v}%` : formatTokens(v))),
      },
    ],
    series: seriesOpts,
    legend: { show: true },
    cursor: { points: { show: true } },
  };

  const data = [xs, ...series.map((s) => s.ys)];
  container.innerHTML = '';
  try {
    const plot = new window.uPlot(opts, data, container);
    activeCharts.push(plot);
  } catch (err) {
    console.error('[dashboard] chart failed to render', err);
    container.innerHTML = `<p class="dash-note">Couldn't draw this chart.</p>`;
  }
}

function resolveVar(name) {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || null;
  } catch {
    return null;
  }
}

function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return hex;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function localDayToDate(dayStr) {
  const [y, m, d] = (dayStr || '').split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

/**
 * Verdict tag for a session's advisor row, matching the Advisor tab's labels.
 * @param {{right_sized?: boolean, recommended_model?: string}} advisor
 * @returns {string}
 */
export function advisorTagLabel(advisor) {
  if (!advisor || advisor.right_sized) return 'Right-Sized';
  return / effort$/.test(String(advisor.recommended_model || '')) ? 'Lower Effort' : 'Better-Suited Tool';
}

function cleanModelName(m) {
  if (!m) return 'Unknown';
  // Current model ids (claude-opus-5-5, gpt-6-luna, gemini-3.8-flash, ...) use the
  // shared friendly-name formatter; a stored recommendation may carry an effort.
  const [model, effort] = String(m).split(' \u00b7 ');
  const name = formatModelName(model);
  return effort ? `${name} at ${effort}` : name;
}

function cleanProjectName(p) {
  if (!p || p === 'default') return 'General Workspace';
  const parts = p.split('/');
  return parts[parts.length - 1] || p;
}

function formatHour(h) {
  const period = h < 12 ? 'AM' : 'PM';
  let hour12 = h % 12;
  if (hour12 === 0) hour12 = 12;
  return `${hour12} ${period}`;
}

function formatTimeAgo(isoStr) {
  const t = new Date(isoStr).getTime();
  if (Number.isNaN(t)) return '-';
  const diffSec = Math.floor((Date.now() - t) / 1000);
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
