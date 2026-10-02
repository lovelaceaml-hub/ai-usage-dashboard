// @ts-check
/**
 * Advisor Tab
 * Under Anthony's 2026-10-01 ruling Claude work is Opus 5.5 only, so the
 * Advisor suggests lower effort on Opus 5.5 or the routing table's better-suited
 * tool, never a smaller Claude model.
 * Sections:
 * - Efficiency and savings metric cards
 * - Weekly headline
 * - "Move work off Claude" calculator (routing-table tools)
 * - Filterable opportunities (All, Claude, Codex, High savings)
 * - Routing-table guidance (read from the API, which reads the one constant
 *   in collector/advisor/routing.js)
 * - Recent classified sessions
 */
import {
  fetchJsonCached, formatTokens, formatModelName, PROVIDER_LABELS, escapeHtml,
} from '../lib.js';

const RECENT_ROWS = 20;
const DEFAULT_OPUS_WEIGHT = 5;

// State
let opportunityFilter = 'all'; // 'all' | 'claude' | 'codex' | 'high'
let currentAdvisorData = null;

/**
 * True when a model id names a Claude model other than Opus 5.5. The tab never
 * shows such a recommendation (older stored rows may still carry one until the
 * collector re-classifies them).
 * @param {string|null|undefined} model
 */
export function isSmallerClaudeName(model) {
  const lower = String(model || '').toLowerCase();
  if (!lower) return false;
  if (lower.includes('opus-5-5') || lower.includes('opus 5.5')) return false;
  return /\b(sonnet|haiku|fable|opus|claude)\b/.test(lower.replace(/[-_.]/g, ' '));
}

/**
 * Display name for a model id or a stored recommendation such as
 * "claude-opus-5-5 · medium effort".
 * @param {string|null|undefined} m
 */
export function cleanModelName(m) {
  if (!m) return 'Unknown';
  const [model, effort] = String(m).split(' · ');
  const name = formatModelName(model);
  return effort ? `${name} at ${effort}` : name;
}

/**
 * Verdict for a session's stored advisor row (from /api/sessions).
 * @param {{actual_model?:string, recommended_model?:string, right_sized?:boolean}|null|undefined} advisor
 * @returns {{label:string, attr:string, rec:string|null}}
 */
export function sessionVerdict(advisor) {
  const matched = { label: 'Well Matched', attr: 'right-sized', rec: null };
  if (!advisor) return matched;
  const rec = String(advisor.recommended_model || '');
  if (!rec || isSmallerClaudeName(rec)) return matched;
  if (/ effort$/.test(rec)) return { label: 'Lower Effort', attr: 'lighter', rec: cleanModelName(rec) };
  const actual = String(advisor.actual_model || '');
  if (rec !== actual && !rec.startsWith('claude-opus-5-5')) {
    return { label: 'Better-Suited Tool', attr: 'lighter', rec: cleanModelName(rec) };
  }
  return matched;
}

/**
 * Card heading for an opportunity from /api/advisor.
 * @param {{kind?:string}} o
 */
export function opportunityTag(o) {
  if (o && o.kind === 'effort') return 'Lower Effort';
  return 'Better-Suited Tool';
}

/**
 * Opus 5.5's weight from the config weights echoed by /api/advisor.
 * @param {any} weights  {claude: {key: weight}}
 */
export function opusWeight(weights) {
  const w = (weights && weights.claude) || {};
  for (const key of Object.keys(w)) {
    if (key === 'default' || key === 'comment') continue;
    if ('claude-opus-5-5'.includes(key.toLowerCase())) return Number(w[key]) || DEFAULT_OPUS_WEIGHT;
  }
  return DEFAULT_OPUS_WEIGHT;
}

/**
 * The calculator's result: moving `tokens` of Opus 5.5 work to another tool
 * frees all of their weighted use from the Claude weekly limit.
 * @param {number} tokens
 * @param {number} weight  Opus 5.5 weight.
 * @param {{label:string, pool:string}|null} row
 */
export function moveOffClaude(tokens, weight, row) {
  const freed = Math.max(0, Math.round((Number(tokens) || 0) * (Number(weight) || 0)));
  return {
    freed,
    text: `Frees about ${formatTokens(freed)} weighted tokens of your Claude weekly limit`,
    note: row ? `${row.label} would use the ${row.pool} instead.` : '',
  };
}

/**
 * Rows for the guidance table, from the routing summary in /api/advisor.
 * @param {any} routing
 * @returns {Array<{job:string, tool:string, why:string}>}
 */
export function guidanceRows(routing) {
  const label = (routing && routing.claudeModelLabel) || 'Opus 5.5';
  const rows = (routing && routing.rows) || {};
  /** @type {Array<{job:string, tool:string, why:string}>} */
  const out = [];
  for (const key of ['mechanical', 'exploration', 'implementation']) {
    const r = rows[key];
    if (!r) continue;
    out.push({
      job: r.job,
      tool: r.label,
      why: r.provider === 'claude'
        ? 'Stays on Claude: plans run from Claude build with Opus 5.5.'
        : `Uses the ${r.pool}, not your Claude weekly limit.`,
    });
  }
  out.push({
    job: 'Planning, review, design, hard debugging',
    tool: `${label}, effort to fit the job`,
    why: 'Claude work is Opus 5.5 only. Light jobs can run at a lower effort.',
  });
  return out;
}

export function renderAdvisor(panel) {
  panel.innerHTML = `
    <div class="dash-section">
      <h2 class="dash-section__title">AI Advisor</h2>
      <p class="dash-section__desc">Looks at your sessions and suggests a lower effort on Opus 5.5 or a better-suited tool from the routing table. It never suggests a smaller Claude model. 100% private on this Mac.</p>

      <div class="adv-metrics-grid" id="adv-metrics-grid">
        <div class="adv-metric-card">
          <span class="adv-metric-card__title">Efficiency Score</span>
          <span class="adv-metric-card__value" id="adv-score-val">&hellip;</span>
          <span class="adv-metric-card__sub" id="adv-score-sub">Sessions with no advice</span>
        </div>
        <div class="adv-metric-card">
          <span class="adv-metric-card__title">Weekly Savings Potential</span>
          <span class="adv-metric-card__value" id="adv-savings-val">&hellip;</span>
          <span class="adv-metric-card__sub" id="adv-savings-sub">Of your Claude weekly limit</span>
        </div>
        <div class="adv-metric-card">
          <span class="adv-metric-card__title">Classified Sessions</span>
          <span class="adv-metric-card__value" id="adv-classified-val">&hellip;</span>
          <span class="adv-metric-card__sub" id="adv-classified-sub">Analyzed by local advisor</span>
        </div>
      </div>
    </div>

    <div class="dash-section">
      <h2 class="dash-section__title">Weekly Insights</h2>
      <div id="dash-advisor-headline"><p class="dash-note">Loading headline&hellip;</p></div>
    </div>

    <div class="dash-section">
      <h2 class="dash-section__title">Move Work Off Claude</h2>
      <p class="dash-section__desc">How much of your Claude weekly limit a job frees when it goes to the routing table's tool instead of Opus 5.5.</p>
      <div class="adv-calc-card">
        <div class="adv-calc-row">
          <div class="adv-calc-group">
            <label class="adv-calc-label" for="adv-calc-to">Better-suited tool</label>
            <select class="adv-calc-select" id="adv-calc-to"><option value="">Loading&hellip;</option></select>
          </div>
          <div class="adv-calc-group">
            <label class="adv-calc-label" for="adv-calc-tokens">Token volume</label>
            <input type="number" class="adv-calc-input" id="adv-calc-tokens" value="100000" step="10000" min="1000">
          </div>
        </div>
        <div class="adv-calc-result" id="adv-calc-result-box">
          <div><span class="adv-calc-result__val" id="adv-calc-savings-text">&hellip;</span></div>
          <div class="dash-note" id="adv-calc-savings-pct"></div>
        </div>
      </div>
    </div>

    <div class="dash-section">
      <div class="dash-controls-row">
        <div>
          <h2 class="dash-section__title">Top Opportunities</h2>
          <p class="dash-section__desc">Sessions that could have used lower effort or a better-suited tool.</p>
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

    <div class="dash-section">
      <h2 class="dash-section__title">Which Tool For Which Job</h2>
      <p class="dash-section__desc">From the routing table.</p>
      <div class="hist-table-wrap" id="dash-advisor-guidance"><p class="dash-note">Loading&hellip;</p></div>
    </div>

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
  panel.querySelectorAll('.adv-filter-bar button').forEach((btn) => {
    btn.addEventListener('click', () => {
      opportunityFilter = btn.getAttribute('data-filter') || 'all';
      panel.querySelectorAll('.adv-filter-bar button').forEach((b) => b.classList.remove('hist-toggle-btn--active'));
      btn.classList.add('hist-toggle-btn--active');
      renderTopOpportunities(panel, currentAdvisorData);
    });
  });

  const toSelect = panel.querySelector('#adv-calc-to');
  const tokenInput = panel.querySelector('#adv-calc-tokens');
  if (toSelect) toSelect.addEventListener('change', () => updateCalc(panel));
  if (tokenInput) tokenInput.addEventListener('input', () => updateCalc(panel));
}

function updateCalc(panel) {
  const toSelect = panel.querySelector('#adv-calc-to');
  const tokenInput = panel.querySelector('#adv-calc-tokens');
  if (!toSelect || !tokenInput) return;
  const data = currentAdvisorData && currentAdvisorData.ok ? currentAdvisorData.data : null;
  const rows = (data && data.currentWeek && data.currentWeek.routing && data.currentWeek.routing.rows) || {};
  const row = rows[toSelect.value] || null;
  const res = moveOffClaude(Number(tokenInput.value) || 0, opusWeight(data && data.weights), row);
  const resText = panel.querySelector('#adv-calc-savings-text');
  const resNote = panel.querySelector('#adv-calc-savings-pct');
  if (resText) resText.textContent = res.text;
  if (resNote) resNote.textContent = res.note;
}

async function loadAdvisor(panel) {
  const result = await fetchJsonCached('/api/advisor', { ttlMs: 60000 });
  if (!panel.isConnected) return;
  currentAdvisorData = result;

  renderEfficiencyMetrics(panel, result);
  renderHeadline(panel, result);
  renderTopOpportunities(panel, result);
  renderGuidance(panel, result);
  renderCalculatorOptions(panel, result);
}

async function loadSessions(panel) {
  const result = await fetchJsonCached(`/api/sessions?days=30&limit=${RECENT_ROWS}`, { ttlMs: 30000 });
  if (!panel.isConnected) return;
  renderRecentSessions(panel, result && result.ok ? result.data.sessions || [] : []);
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
  const withAdvice = totals.overProvisioned || 0;
  const matched = Math.max(0, classified - withAdvice);
  const score = classified > 0 ? Math.round((matched / classified) * 100) : 100;

  if (scoreVal) scoreVal.textContent = `${score}%`;
  if (scoreSub) scoreSub.textContent = `${matched} of ${classified} sessions well matched`;
  if (savingsVal) savingsVal.textContent = totals.savingsPctOfWeekly != null ? `~${totals.savingsPctOfWeekly}%` : 'Not enough data';
  if (savingsSub) {
    savingsSub.textContent = totals.savingsPctOfWeekly != null
      ? 'Of your Claude weekly limit, by moving jobs to better-suited tools'
      : 'Shown once the Claude weekly limit is at least 10% used';
  }
  if (classifiedVal) classifiedVal.textContent = `${classified}`;
  if (classifiedSub) classifiedSub.textContent = 'Sessions analyzed this week';
}

function renderHeadline(panel, result) {
  const mount = panel.querySelector('#dash-advisor-headline');
  if (!mount) return;

  if (!result || !result.ok || !result.data || !result.data.currentWeek) {
    mount.innerHTML = `<div class="dash-card"><p class="dash-note">The advisor is monitoring your session history. No advice at this time.</p></div>`;
    return;
  }

  const cw = result.data.currentWeek;
  mount.innerHTML = `
    <div class="dash-card">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
        <span class="ac-card__model-tag">Weekly Summary</span>
        <span class="ac-card__meta">Week of ${escapeHtml(formatWeekOf(cw.weekStart))}</span>
      </div>
      <p style="font-size:var(--text-md-size); font-weight:var(--weight-semibold); margin:0 0 6px;">${escapeHtml(cw.headline || 'Your sessions look well matched.')}</p>
      <p class="dash-note">${escapeHtml((cw.totals && cw.totals.sessions) ? `${cw.totals.sessions} total sessions inspected.` : '')}</p>
    </div>
  `;
}

function renderTopOpportunities(panel, result) {
  const mount = panel.querySelector('#dash-advisor-top');
  if (!mount) return;

  if (!result || !result.ok || !result.data || !result.data.currentWeek || !Array.isArray(result.data.currentWeek.opportunities)) {
    mount.innerHTML = `<p class="dash-note">No advice for this period.</p>`;
    return;
  }

  let opps = result.data.currentWeek.opportunities.filter((o) => !isSmallerClaudeName(o.recommendedModel));
  if (opportunityFilter === 'claude') opps = opps.filter((o) => o.provider === 'claude');
  if (opportunityFilter === 'codex') opps = opps.filter((o) => o.provider === 'codex');
  if (opportunityFilter === 'high') opps = opps.filter((o) => (o.savingsWeighted || 0) > 50000);

  if (!opps.length) {
    mount.innerHTML = `<p class="dash-note">No advice matching filter "${escapeHtml(opportunityFilter)}".</p>`;
    return;
  }

  mount.innerHTML = opps.slice(0, 6).map((o) => {
    const current = `${formatModelName(o.actualModel)}${o.actualEffort ? ` at ${o.actualEffort}` : ''}`;
    const saves = o.savingsWeighted
      ? `Frees ~${formatTokens(o.savingsWeighted)} weighted tokens`
      : (o.kind === 'effort' ? 'Savings from lower effort are not measured' : 'Same weekly pool');
    const source = o.source ? ` (from ${escapeHtml(o.source)})` : '';
    return `
    <div class="dash-card" style="display:flex; flex-direction:column; gap:8px;">
      <div style="display:flex; align-items:center; justify-content:space-between;">
        <span class="adv-verdict-tag" data-verdict="lighter">${opportunityTag(o)}</span>
        <span class="dash-note">${escapeHtml(PROVIDER_LABELS[o.provider] || o.provider)}</span>
      </div>
      <div><strong>Ran:</strong> ${escapeHtml(current)} &rarr; <strong>Suggested:</strong> ${escapeHtml(o.recommendedLabel || formatModelName(o.recommendedModel))}${source}</div>
      ${o.firstPrompt ? `<div class="hist-detail-box__prompt">${escapeHtml(o.firstPrompt)}</div>` : ''}
      <div class="dash-note">${escapeHtml(saves)}</div>
    </div>`;
  }).join('');
}

function renderGuidance(panel, result) {
  const mount = panel.querySelector('#dash-advisor-guidance');
  if (!mount) return;
  const routing = result && result.ok && result.data && result.data.currentWeek ? result.data.currentWeek.routing : null;
  if (!routing) {
    mount.innerHTML = `<p class="dash-note">Routing guidance is not available right now.</p>`;
    return;
  }
  mount.innerHTML = `
    <table class="adv-guidance-table">
      <thead><tr><th>Kind of job</th><th>Use</th><th>Why</th></tr></thead>
      <tbody>
        ${guidanceRows(routing).map((r) => `
          <tr>
            <td><strong>${escapeHtml(r.job)}</strong></td>
            <td><span class="adv-verdict-tag" data-verdict="right-sized">${escapeHtml(r.tool)}</span></td>
            <td>${escapeHtml(r.why)}</td>
          </tr>`).join('')}
      </tbody>
    </table>
  `;
}

function renderCalculatorOptions(panel, result) {
  const toSelect = panel.querySelector('#adv-calc-to');
  if (!toSelect) return;
  const rows = (result && result.ok && result.data && result.data.currentWeek && result.data.currentWeek.routing
    && result.data.currentWeek.routing.rows) || {};
  // Only tools outside Claude free Claude weekly capacity.
  const keys = Object.keys(rows).filter((k) => rows[k] && rows[k].provider !== 'claude');
  toSelect.innerHTML = keys.length
    ? keys.map((k, i) => `<option value="${escapeHtml(k)}"${i === 0 ? ' selected' : ''}>${escapeHtml(rows[k].label)} (${escapeHtml(rows[k].job)})</option>`).join('')
    : '<option value="">No tools available</option>';
  updateCalc(panel);
}

function renderRecentSessions(panel, sessions) {
  const mount = panel.querySelector('#dash-advisor-recent');
  if (!mount) return;

  if (!sessions || !sessions.length) {
    mount.innerHTML = `<p class="dash-note">No recent sessions found.</p>`;
    return;
  }

  const rows = sessions.slice(0, RECENT_ROWS).map((s) => {
    const v = sessionVerdict(s.advisor);
    return `
      <tr>
        <td><strong>${escapeHtml(PROVIDER_LABELS[s.provider] || s.provider)}</strong></td>
        <td>${escapeHtml(cleanProjectName(s.project))}</td>
        <td>${escapeHtml(Object.keys(s.models || {}).map(cleanModelName).join(', ') || 'Default')}</td>
        <td><span class="adv-verdict-tag" data-verdict="${v.attr}">${v.label}</span>${v.rec ? ` <span class="dash-note">${escapeHtml(v.rec)}</span>` : ''}</td>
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
