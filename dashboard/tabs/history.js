// @ts-check
/**
 * History tab: two uPlot trend charts (limit % over time from snapshots,
 * daily tokens by provider from daily rollups) plus the peak-hours section
 * (7x24 heatmap + plain-English top-time-frames summary). Chart code follows
 * the dataviz skill: one fixed categorical color per series, a legend,
 * recessive grid/axes, and a hover layer (uPlot's built-in cursor + legend).
 *
 * /api/peak-hours may 404 until the collector engine work lands — that
 * section renders its own "not available yet" state rather than blocking
 * the rest of the tab.
 */
import { fetchJsonCached, formatTokens, formatDay, PROVIDER_LABELS, emptyState } from '../lib.js';

const SNAPSHOT_CHART_DAYS = 7;
const DAILY_CHART_DAYS = 90;
const PEAK_HOURS_DAYS = 90;
const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WINDOW_KEY_LABELS = {
  five_hour: '5-hour', seven_day: 'Weekly', seven_day_opus: 'Weekly Opus',
  seven_day_sonnet: 'Weekly Sonnet', primary: 'Weekly', secondary: 'Secondary',
};

let activeCharts = [];
let resizeHandlerInstalled = false;
let peakHoursCacheKey = null;
let peakHoursResponse = null; // cached parsed /api/peak-hours result
let selectedPeakProvider = 'claude';

function installResizeHandler() {
  if (resizeHandlerInstalled) return;
  resizeHandlerInstalled = true;
  window.addEventListener('resize', () => {
    activeCharts.forEach((c) => {
      try {
        const width = c.root && c.root.parentElement ? c.root.parentElement.clientWidth : null;
        if (width) c.setSize({ width, height: 220 });
      } catch {
        // chart already torn down; ignore
      }
    });
  });
}

export function renderHistory(panel, state) {
  installResizeHandler();
  activeCharts.forEach((c) => { try { c.destroy(); } catch { /* noop */ } });
  activeCharts = [];

  panel.innerHTML = `
    <div class="dash-section">
      <h2 class="dash-section__title">Usage trends</h2>
      <p class="dash-section__desc">The left chart is the last ${SNAPSHOT_CHART_DAYS} days of the official limit percentage. The right chart is locally measured tokens, weighted by how heavily each model counts against your limits.</p>
      <div class="dash-grid--2">
        <div class="ct-container">
          <div class="ct-header">
            <h3 class="ct-title">Limit % over time</h3>
            <span class="ct-subtitle">Last ${SNAPSHOT_CHART_DAYS} days</span>
          </div>
          <div class="dash-chart-wrap" id="dash-chart-pct"></div>
        </div>
        <div class="ct-container">
          <div class="ct-header">
            <h3 class="ct-title">Daily tokens by provider</h3>
            <span class="ct-subtitle">Weighted, measured locally &middot; last ${DAILY_CHART_DAYS} days</span>
          </div>
          <div class="dash-chart-wrap" id="dash-chart-tokens"></div>
        </div>
      </div>
    </div>

    <div class="dash-section">
      <div class="dash-controls-row">
        <div>
          <h2 class="dash-section__title">Peak hours</h2>
          <p class="dash-section__desc">When during the week your tokens actually get spent.</p>
        </div>
        <select class="dash-select" id="dash-peak-provider" aria-label="Provider">
          <option value="claude"${selectedPeakProvider === 'claude' ? ' selected' : ''}>Claude</option>
          <option value="codex"${selectedPeakProvider === 'codex' ? ' selected' : ''}>Codex</option>
        </select>
      </div>
      <div class="dash-card" id="dash-peak-hours"><p class="dash-note">Loading&hellip;</p></div>
    </div>
  `;

  loadPctChart(panel);
  loadTokensChart(panel);
  loadPeakHours(panel);

  const select = panel.querySelector('#dash-peak-provider');
  if (select) {
    select.addEventListener('change', () => {
      selectedPeakProvider = select.value;
      renderPeakHoursSection(panel);
    });
  }
}

// ---------------------------------------------------------------------
// Chart 1 — limit % over time (stepped: a % holds until the next poll)
// ---------------------------------------------------------------------
async function loadPctChart(panel) {
  const mount = panel.querySelector('#dash-chart-pct');
  if (!mount) return;
  const result = await fetchJsonCached(`/api/history?days=${SNAPSHOT_CHART_DAYS}`, { ttlMs: 45000 });
  if (!panel.isConnected || !mount.isConnected) return;

  if (!result.ok || !result.data || !Array.isArray(result.data.snapshots)) {
    mount.innerHTML = `<p class="dash-note">Couldn't load limit history right now.</p>`;
    return;
  }
  const snapshots = result.data.snapshots;
  if (!snapshots.length) {
    mount.innerHTML = `<p class="dash-note">No limit history yet — check back after a few polls.</p>`;
    return;
  }

  const groups = new Map(); // "provider:window_key" -> [{t,v}]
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
async function loadTokensChart(panel) {
  const mount = panel.querySelector('#dash-chart-tokens');
  if (!mount) return;
  const result = await fetchJsonCached(`/api/history?days=${DAILY_CHART_DAYS}`, { ttlMs: 60000 });
  if (!panel.isConnected || !mount.isConnected) return;

  if (!result.ok || !result.data || !Array.isArray(result.data.daily)) {
    mount.innerHTML = `<p class="dash-note">Couldn't load daily usage right now.</p>`;
    return;
  }
  const daily = result.data.daily;
  if (!daily.length) {
    mount.innerHTML = `<p class="dash-note">No daily history yet.</p>`;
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

function localDayToDate(dayStr) {
  const [y, m, d] = dayStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

// ---------------------------------------------------------------------
// uPlot chart builder — shared shape for both charts, themed entirely via
// design/components/chart-theme tokens (resolved to real color values since
// canvas drawing can't consume CSS var() directly).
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
      fill: percent ? undefined : hexToRgba(color, 0.14),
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

// ---------------------------------------------------------------------
// Peak-hours heatmap
// ---------------------------------------------------------------------
async function loadPeakHours(panel) {
  const url = `/api/peak-hours?days=${PEAK_HOURS_DAYS}`;
  if (peakHoursCacheKey !== url) {
    peakHoursResponse = await fetchJsonCached(url, { ttlMs: 120000 });
    peakHoursCacheKey = url;
  }
  if (!panel.isConnected) return;
  renderPeakHoursSection(panel);
}

function renderPeakHoursSection(panel) {
  const mount = panel.querySelector('#dash-peak-hours');
  if (!mount) return;
  const result = peakHoursResponse;

  if (!result || !result.ok || !result.data || !result.data.providers) {
    mount.innerHTML = emptyState(
      'Peak-hours data not available yet',
      "This part of the collector hasn't finished landing yet. Once it does, this section will show which hours and days use the most tokens — no changes needed here."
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

  const grid = providerData.weighted; // 7 (Sun..Sat) x 24
  let max = 0;
  for (const row of grid) for (const v of row) if (v > max) max = v;

  const peakWindows = normalizePeakWindows(
    (result.data.providerPeakWindows && result.data.providerPeakWindows[selectedPeakProvider]) || []
  );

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
      const isPeak = peakWindows.some((w) => w.dow.has(dow) && hour >= w.startHour && hour <= w.endHour);
      const cls = isPeak ? 'ph-cell ph-cell--peak-window' : 'ph-cell';
      const title = `${dayLabel} ${formatHour(hour)} — ${formatTokens(v)} weighted tokens`;
      return `<div class="${cls}" style="--intensity:${intensity}" title="${title}"></div>`;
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
      <div class="ph-stats">
        <p class="ph-stats__title">Top time frames</p>
        ${topFrames.length
          ? topFrames.slice(0, 5).map((f) => `<div class="ph-stat-row"><span class="ph-stat-row__label">${escapeHtml(f.label)}</span><span class="ph-stat-row__value">${Math.round((f.shareOfWeek || 0) * 100)}% of weekly usage</span></div>`).join('')
          : `<p class="dash-note">Not enough history yet to name top time frames.</p>`}
      </div>
      <p class="ph-footnote">Measured locally from your own session history &mdash; nothing leaves this Mac. Claude has no busy-hour penalty as of May 2026 &mdash; usage counts the same at any hour.</p>
    </div>
  `;
}

function formatHour(h) {
  const period = h < 12 ? 'AM' : 'PM';
  let hour12 = h % 12;
  if (hour12 === 0) hour12 = 12;
  return `${hour12} ${period}`;
}

/** providerPeakWindows entries: {days:[0-6 or "Mon"...], startHour, endHour, note}.
 * Empty today (Anthropic removed busy-hour throttling May 2026) — this just
 * makes the shading config-driven for if it's ever reintroduced. */
function normalizePeakWindows(windows) {
  if (!Array.isArray(windows)) return [];
  return windows.map((w) => {
    const dowSet = new Set();
    (w.days || []).forEach((d) => {
      if (typeof d === 'number') dowSet.add(d);
      else if (typeof d === 'string') {
        const idx = DOW_LABELS.findIndex((label) => label.toLowerCase().startsWith(d.slice(0, 3).toLowerCase()));
        if (idx >= 0) dowSet.add(idx);
      }
    });
    return { dow: dowSet, startHour: w.startHour ?? 0, endHour: w.endHour ?? 23 };
  }).filter((w) => w.dow.size > 0);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
