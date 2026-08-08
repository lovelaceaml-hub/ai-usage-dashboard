// @ts-check
/**
 * Enhanced Advisor Tab
 * Features:
 * - Model Efficiency Score & Savings Metric Cards
 * - Weekly Headline & Summary
 * - Interactive Model Savings Calculator (Model cost simulator)
 * - Filterable Top Over-provisioned Opportunities (All, Claude, Codex, High Savings)
 * - Task-to-Model Recommendation Matrix
 * - Recent Classified Sessions Log
 */
import {
  fetchJsonCached, formatTokens, PROVIDER_LABELS, emptyState, escapeHtml,
} from '../lib.js';

const TAB_KEY = 'advisor';
const RECENT_ROWS = 20;

// State
let opportunityFilter = 'all'; // 'all' | 'claude' | 'codex' | 'high'
let currentAdvisorData = null;
let currentSessionsData = null;

// Model Weight Multipliers (for calculator)
const MODEL_WEIGHTS = {
  'claude-3-7-sonnet': 1.0,
  'claude-3-5-sonnet': 1.0,
  'claude-3-5-haiku': 0.25,
  'sol': 1.0,
  'terra': 0.50,
  'luna': 0.25,
};

export function renderAdvisor(panel, state) {
  panel.innerHTML = `
    <!-- Top Section: Title & Description -->
    <div class="dash-section">
      <h2 class="dash-section__title">AI Advisor</h2>
      <p class="dash-section__desc">Local intelligence engine analyzing session history to maximize your subscription limit efficiency &mdash; 100% private on this Mac.</p>

      <!-- Efficiency & Savings Metric Cards -->
      <div class="adv-metrics-grid" id="adv-metrics-grid">
        <div class="adv-metric-card">
          <span class="adv-metric-card__title">Efficiency Score</span>
          <span class="adv-metric-card__value" id="adv-score-val">&hellip;</span>
          <span class="adv-metric-card__sub" id="adv-score-sub">Based on session tier sizing</span>
        </div>
        <div class="adv-metric-card">
          <span class="adv-metric-card__title">Weekly Savings Potential</span>
          <span class="adv-metric-card__value" id="adv-savings-val">&hellip;</span>
          <span class="adv-metric-card__sub" id="adv-savings-sub">Estimated rate limit capacity</span>
        </div>
        <div class="adv-metric-card">
          <span class="adv-metric-card__title">Classified Sessions</span>
          <span class="adv-metric-card__value" id="adv-classified-val">&hellip;</span>
          <span class="adv-metric-card__sub" id="adv-classified-sub">Analyzed by local advisor</span>
        </div>
      </div>
    </div>

    <!-- Section 1: Weekly Headline Card -->
    <div class="dash-section">
      <h2 class="dash-section__title">Weekly Insights</h2>
      <div id="dash-advisor-headline"><p class="dash-note">Loading headline&hellip;</p></div>
    </div>

    <!-- Section 2: Interactive Model Savings Calculator -->
    <div class="dash-section">
      <h2 class="dash-section__title">Model Savings Simulator</h2>
      <p class="dash-section__desc">Calculate how many weighted tokens and limit capacity you save when switching models.</p>
      <div class="adv-calc-card">
        <div class="adv-calc-row">
          <div class="adv-calc-group">
            <label class="adv-calc-label" for="adv-calc-from">Current Model</label>
            <select class="adv-calc-select" id="adv-calc-from">
              <option value="claude-3-7-sonnet" selected>Sonnet 3.7 (1.0x)</option>
              <option value="sol">Sol (1.0x)</option>
            </select>
          </div>
          <div class="adv-calc-group">
            <label class="adv-calc-label" for="adv-calc-to">Target Lighter Model</label>
            <select class="adv-calc-select" id="adv-calc-to">
              <option value="claude-3-5-haiku" selected>Haiku 3.5 (0.25x weight)</option>
              <option value="luna">Luna (0.25x weight)</option>
              <option value="terra">Terra (0.50x weight)</option>
            </select>
          </div>
          <div class="adv-calc-group">
            <label class="adv-calc-label" for="adv-calc-tokens">Token Volume</label>
            <input type="number" class="adv-calc-input" id="adv-calc-tokens" value="100000" step="10000" min="1000">
          </div>
        </div>
        <div class="adv-calc-result" id="adv-calc-result-box">
          <div>
            <span class="adv-calc-result__val" id="adv-calc-savings-text">Saves ~75,000 weighted tokens</span>
          </div>
          <div class="dash-note" id="adv-calc-savings-pct">75% reduction in limit consumption for this workload</div>
        </div>
      </div>
    </div>

    <!-- Section 3: Top Opportunities (Filterable) -->
    <div class="dash-section">
      <div class="dash-controls-row">
        <div>
          <h2 class="dash-section__title">Top Optimization Opportunities</h2>
          <p class="dash-section__desc">Sessions where a lighter model would have achieved the same result.</p>
        </div>
        <div class="adv-filter-bar">
          <button class="hist-toggle-btn ${opportunityFilter === 'all' ? 'hist-toggle-btn--active' : ''}" data-filter="all">All</button>
          <button class="hist-toggle-btn ${opportunityFilter === 'claude' ? 'hist-toggle-btn--active' : ''}" data-filter="claude">Claude</button>
          <button class="hist-toggle-btn ${opportunityFilter === 'codex' ? 'hist-toggle-btn--active' : ''}" data-filter="codex">Codex</button>
          <button class="hist-toggle-btn ${opportunityFilter === 'high' ? 'hist-toggle-btn--active' : ''}" data-filter="high">High Savings</button>
        </div>
      </div>
      <div class="dash-grid" id="dash-advisor-top"><p class="dash-note">Loading opportunities&hellip;</p></div>
    </div>

    <!-- Section 4: Task-to-Model Recommendation Matrix -->
    <div class="dash-section">
      <h2 class="dash-section__title">Task-to-Model Guidance Cheat Sheet</h2>
      <p class="dash-section__desc">Recommended model tiers based on workload complexity to get maximum output per limit cycle.</p>
      <div class="hist-table-wrap">
        <table class="adv-guidance-table">
          <thead>
            <tr>
              <th>Workload / Task Type</th>
              <th>Recommended Model</th>
              <th>Reason & Savings</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Simple Refactoring & Formatting</strong><br><span class="dash-note">Formatting JSON/Markdown, renaming variables, docstrings</span></td>
              <td><span class="adv-verdict-tag" data-verdict="right-sized">Haiku 3.5 / Luna</span></td>
              <td>Uses 75% less limit budget with instant response speed.</td>
            </tr>
            <tr>
              <td><strong>Routine Component Code & Scripts</strong><br><span class="dash-note">Writing standard React components, CSS styling, unit tests</span></td>
              <td><span class="adv-verdict-tag" data-verdict="right-sized">Sonnet 3.5 / Terra</span></td>
              <td>Optimal balance of code quality and reasonable limit consumption.</td>
            </tr>
            <tr>
              <td><strong>Complex Architecture & Deep Debugging</strong><br><span class="dash-note">System architecture planning, multi-file refactoring, difficult bugs</span></td>
              <td><span class="adv-verdict-tag" data-verdict="lighter">Sonnet 3.7 / Sol</span></td>
              <td>High reasoning capability; reserve for high-complexity tasks.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Section 5: Recent Classified Sessions -->
    <div class="dash-section">
      <h2 class="dash-section__title">Recent Session Classification</h2>
      <p class="dash-section__desc">The last ${RECENT_ROWS} sessions with advisor verdicts.</p>
      <div class="dash-card" id="dash-advisor-recent"><p class="dash-note">Loading recent sessions&hellip;</p></div>
    </div>
  `;

  bindAdvisorControls(panel);
  loadAdvisor(panel);
  loadSessions(panel);
}

function bindAdvisorControls(panel) {
  // Filter buttons for opportunities
  panel.querySelectorAll('.adv-filter-bar button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filter = btn.getAttribute('data-filter') || 'all';
      opportunityFilter = filter;
      panel.querySelectorAll('.adv-filter-bar button').forEach((b) => b.classList.remove('hist-toggle-btn--active'));
      btn.classList.add('hist-toggle-btn--active');
      renderTopOpportunities(panel, currentAdvisorData);
    });
  });

  // Calculator inputs
  const fromSelect = panel.querySelector('#adv-calc-from');
  const toSelect = panel.querySelector('#adv-calc-to');
  const tokenInput = panel.querySelector('#adv-calc-tokens');

  const updateCalc = () => {
    if (!fromSelect || !toSelect || !tokenInput) return;
    const fromModel = fromSelect.value;
    const toModel = toSelect.value;
    const tokens = Number(tokenInput.value) || 0;

    const wFrom = MODEL_WEIGHTS[fromModel] || 1.0;
    const wTo = MODEL_WEIGHTS[toModel] || 0.25;

    const weightedFrom = tokens * wFrom;
    const weightedTo = tokens * wTo;
    const saved = Math.max(0, weightedFrom - weightedTo);
    const pctSaved = weightedFrom > 0 ? Math.round((saved / weightedFrom) * 100) : 0;

    const resText = panel.querySelector('#adv-calc-savings-text');
    const resPct = panel.querySelector('#adv-calc-savings-pct');
    if (resText) resText.textContent = `Saves ~${formatTokens(saved)} weighted tokens`;
    if (resPct) resPct.textContent = `${pctSaved}% reduction in rate limit consumption for this task`;
  };

  if (fromSelect) fromSelect.addEventListener('change', updateCalc);
  if (toSelect) toSelect.addEventListener('change', updateCalc);
  if (tokenInput) tokenInput.addEventListener('input', updateCalc);
}

async function loadAdvisor(panel) {
  const result = await fetchJsonCached('/api/advisor', { ttlMs: 60000 });
  if (!panel.isConnected) return;
  currentAdvisorData = result;

  renderEfficiencyMetrics(panel, result);
  renderHeadline(panel, result);
  renderTopOpportunities(panel, result);
}

async function loadSessions(panel) {
  const result = await fetchJsonCached(`/api/sessions?days=30&limit=${RECENT_ROWS}`, { ttlMs: 30000 });
  if (!panel.isConnected) return;
  currentSessionsData = result && result.ok ? result.data.sessions || [] : [];

  renderRecentSessions(panel, currentSessionsData);
}

function renderEfficiencyMetrics(panel, result) {
  const scoreVal = panel.querySelector('#adv-score-val');
  const scoreSub = panel.querySelector('#adv-score-sub');
  const savingsVal = panel.querySelector('#adv-savings-val');
  const savingsSub = panel.querySelector('#adv-savings-sub');
  const classifiedVal = panel.querySelector('#adv-classified-val');
  const classifiedSub = panel.querySelector('#adv-classified-sub');

  if (!result || !result.ok || !result.data || !result.data.currentWeek) {
    if (scoreVal) scoreVal.textContent = '100%';
    if (savingsVal) savingsVal.textContent = '0%';
    if (classifiedVal) classifiedVal.textContent = '0';
    return;
  }

  const totals = result.data.currentWeek.totals || {};
  const classified = totals.classified || 0;
  const overProv = totals.overProvisioned || 0;
  const rightSized = Math.max(0, classified - overProv);
  const score = classified > 0 ? Math.round((rightSized / classified) * 100) : 100;
  const savingsPct = totals.savingsPctOfWeekly != null ? Math.round(totals.savingsPctOfWeekly) : 0;

  if (scoreVal) scoreVal.textContent = `${score}%`;
  if (scoreSub) scoreSub.textContent = `${rightSized} of ${classified} sessions right-sized`;
  if (savingsVal) savingsVal.textContent = `~${savingsPct}%`;
  if (savingsSub) savingsSub.textContent = 'Of weekly rate limit capacity saveable';
  if (classifiedVal) classifiedVal.textContent = `${classified}`;
  if (classifiedSub) classifiedSub.textContent = 'Sessions analyzed this week';
}

function renderHeadline(panel, result) {
  const mount = panel.querySelector('#dash-advisor-headline');
  if (!mount) return;

  if (!result || !result.ok || !result.data || !result.data.currentWeek) {
    mount.innerHTML = `<div class="dash-card"><p class="dash-note">The advisor is monitoring your session history. No optimization alerts at this time.</p></div>`;
    return;
  }

  const cw = result.data.currentWeek;
  mount.innerHTML = `
    <div class="dash-card">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
        <span class="ac-card__model-tag">Weekly Summary</span>
        <span class="ac-card__meta">Week of ${escapeHtml(formatWeekOf(cw.weekStart))}</span>
      </div>
      <p style="font-size:var(--text-md-size); font-weight:var(--weight-semibold); margin:0 0 6px;">${escapeHtml(cw.headline || 'Your model choices look healthy.')}</p>
      <p class="dash-note">${escapeHtml((cw.totals && cw.totals.sessions) ? `${cw.totals.sessions} total sessions inspected.` : '')}</p>
    </div>
  `;
}

function renderTopOpportunities(panel, result) {
  const mount = panel.querySelector('#dash-advisor-top');
  if (!mount) return;

  if (!result || !result.ok || !result.data || !result.data.currentWeek || !Array.isArray(result.data.currentWeek.opportunities)) {
    mount.innerHTML = `<p class="dash-note">No over-provisioned sessions detected in this period.</p>`;
    return;
  }

  let opps = result.data.currentWeek.opportunities;

  if (opportunityFilter === 'claude') opps = opps.filter((o) => o.provider === 'claude');
  if (opportunityFilter === 'codex') opps = opps.filter((o) => o.provider === 'codex');
  if (opportunityFilter === 'high') opps = opps.filter((o) => (o.savingsWeighted || 0) > 50000);

  if (!opps.length) {
    mount.innerHTML = `<p class="dash-note">No opportunities matching filter "${escapeHtml(opportunityFilter)}".</p>`;
    return;
  }

  mount.innerHTML = opps.slice(0, 6).map((o) => `
    <div class="dash-card" style="display:flex; flex-direction:column; gap:8px;">
      <div style="display:flex; align-items:center; justify-content:space-between;">
        <span class="adv-verdict-tag" data-verdict="lighter">Lighter Model Option</span>
        <span class="dash-note">${PROVIDER_LABELS[o.provider] || o.provider}</span>
      </div>
      <div><strong>Current:</strong> ${cleanModelName(o.actualModel)} &rarr; <strong>Rec:</strong> ${cleanModelName(o.recommendedModel)}</div>
      ${o.firstPrompt ? `<div class="hist-detail-box__prompt">${escapeHtml(o.firstPrompt)}</div>` : ''}
      <div class="dash-note">Saves ~${formatTokens(o.savingsWeighted || 0)} weighted tokens</div>
    </div>
  `).join('');
}

function renderRecentSessions(panel, sessions) {
  const mount = panel.querySelector('#dash-advisor-recent');
  if (!mount) return;

  if (!sessions || !sessions.length) {
    mount.innerHTML = `<p class="dash-note">No recent sessions found.</p>`;
    return;
  }

  const rows = sessions.slice(0, RECENT_ROWS).map((s) => {
    const isRight = !s.advisor || s.advisor.right_sized;
    const verdictLabel = isRight ? 'Right-Sized' : 'Could Be Lighter';
    const verdictAttr = isRight ? 'right-sized' : 'lighter';

    return `
      <tr>
        <td><strong>${escapeHtml(PROVIDER_LABELS[s.provider] || s.provider)}</strong></td>
        <td>${escapeHtml(cleanProjectName(s.project))}</td>
        <td>${escapeHtml(Object.keys(s.models || {}).map(cleanModelName).join(', ') || 'Default')}</td>
        <td><span class="adv-verdict-tag" data-verdict="${verdictAttr}">${verdictLabel}</span></td>
      </tr>
    `;
  }).join('');

  mount.innerHTML = `
    <table class="hist-table">
      <thead>
        <tr>
          <th>Provider</th>
          <th>Project</th>
          <th>Models Used</th>
          <th>Advisor Verdict</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  `;
}

function cleanModelName(m) {
  if (!m) return 'Unknown';
  return m.replace(/^claude-3-7-/, 'Sonnet 3.7 ')
          .replace(/^claude-3-5-sonnet.*/, 'Sonnet 3.5')
          .replace(/^claude-3-5-haiku.*/, 'Haiku 3.5')
          .replace(/^gpt-4o.*/, 'GPT-4o')
          .replace(/^o3-mini.*/, 'o3-mini')
          .replace(/^gemini-2.5-flash.*/, 'Gemini 2.5 Flash');
}

function cleanProjectName(p) {
  if (!p || p === 'default') return 'General Workspace';
  const parts = p.split('/');
  return parts[parts.length - 1] || p;
}

function formatWeekOf(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
