// @ts-check
/**
 * Advisor tab (Phase 4) — model-advisor verdicts in plain English. Reads two
 * engine endpoints:
 *  - /api/advisor: this week's headline + top-5 over-provisioned sessions +
 *    last week's (optional) report, all pre-summarized server-side.
 *  - /api/sessions: the raw recent-session list (used for the "recent
 *    sessions" table, which shows every session — classified or not).
 * Both endpoints may still 501 while the engine lands; every section below
 * degrades to an honest "still looking at your sessions" state independently
 * rather than blanking the tab or throwing.
 */
import {
  fetchJsonCached, formatModelName, formatTokens, formatResetAbsolute,
  formatDay, PROVIDER_LABELS, emptyState, escapeHtml,
} from '../lib.js';

const TAB_KEY = 'advisor';
const SESSIONS_DAYS = 30;
const SESSIONS_LIMIT = 50;
const RECENT_ROWS = 20;
const MAX_OPPORTUNITIES = 5;

// Persisted across re-renders (the 30s status poll re-renders the whole tab)
// so toggling "last week's report" open doesn't snap shut every poll.
let lastWeekExpanded = false;

/**
 * Weekly-limit percentages: whole numbers when >= 1, one decimal below that,
 * and "less than 0.1" for tiny-but-nonzero values — so the headline and the
 * big stat can never disagree ("0.2%" vs "0%").
 * @param {number} pct
 * @returns {string}
 */
function formatLimitPct(pct) {
  if (pct >= 1) return String(Math.round(pct));
  if (pct >= 0.1) return pct.toFixed(1);
  if (pct > 0) return 'less than 0.1';
  return '0';
}

export function renderAdvisor(panel, state) {
  panel.innerHTML = `
    <div class="dash-section">
      <h2 class="dash-section__title">Advisor</h2>
      <p class="dash-section__desc">Tells you when a lighter model would have done the job just as well &mdash; based only on your own local session history, no data leaves this Mac.</p>
      <div id="dash-advisor-headline">${loadingCard()}</div>
    </div>

    <div class="dash-section">
      <h2 class="dash-section__title">Top opportunities this week</h2>
      <p class="dash-section__desc">Sessions where a cheaper model would very likely have handled the work just as well.</p>
      <div class="dash-grid" id="dash-advisor-top"><p class="dash-note">Loading&hellip;</p></div>
    </div>

    <div class="dash-section">
      <h2 class="dash-section__title">Recent sessions</h2>
      <p class="dash-section__desc">The last ${RECENT_ROWS} sessions across Claude and Codex, with the advisor's verdict on each.</p>
      <div class="dash-card" id="dash-advisor-recent"><p class="dash-note">Loading&hellip;</p></div>
    </div>

    <div class="dash-section" id="dash-advisor-lastweek-wrap"></div>
  `;

  loadAdvisor(panel);
  loadSessions(panel);
}

function loadingCard() {
  return `<div class="ac-card ac-card--placeholder">
    <div class="ac-card__header"><span class="ac-card__model-tag">This week</span></div>
    <p class="dash-note">Loading&hellip;</p>
  </div>`;
}

function isStillActive(panel) {
  return panel.isConnected && (location.hash || '').replace(/^#/, '') === TAB_KEY;
}

// ---------------------------------------------------------------------
// /api/advisor — headline card, top opportunities, last week's report
// ---------------------------------------------------------------------
async function loadAdvisor(panel) {
  const result = await fetchJsonCached('/api/advisor', { ttlMs: 60000 });
  if (!isStillActive(panel)) return;
  renderHeadline(panel, result);
  renderTopOpportunities(panel, result);
  renderLastWeek(panel, result);
}

function renderHeadline(panel, result) {
  const mount = panel.querySelector('#dash-advisor-headline');
  if (!mount) return;

  if (!result.ok || !result.data || !result.data.currentWeek) {
    mount.innerHTML = degradedAdvisorCard(result);
    return;
  }

  const cw = result.data.currentWeek;
  const totals = cw.totals || {};
  const hasVerdict = (totals.classified || 0) > 0;
  const overProvisioned = (totals.overProvisioned || 0) > 0;
  const pct = totals.savingsPctOfWeekly;

  const cardClass = hasVerdict ? 'ac-card' : 'ac-card ac-card--placeholder';
  const verdictAttr = hasVerdict ? ` data-verdict="${overProvisioned ? 'over-provisioned' : 'justified'}"` : '';

  const savingsValue = pct != null
    ? `&asymp;${formatLimitPct(pct)}% of your weekly limit`
    : (hasVerdict ? 'Not enough data to estimate yet' : 'No sessions classified yet');
  const savingsLabel = pct != null
    ? 'estimated, approximate &middot; measured locally'
    : 'measured locally';

  const reasonText = totals.sessions
    ? `${totals.sessions} session${totals.sessions === 1 ? '' : 's'} looked at, ${totals.classified || 0} classified, ${totals.overProvisioned || 0} could have used a lighter model.`
    : 'The advisor is still looking at your sessions &mdash; check back soon.';

  mount.innerHTML = `<div class="${cardClass}"${verdictAttr}>
    <div class="ac-card__header">
      <span class="ac-card__model-tag">This week</span>
      <span class="ac-card__meta">${escapeHtml(formatWeekOf(cw.weekStart))}</span>
    </div>
    <div>
      <p class="ac-card__prompt-label">Summary</p>
      <p class="ac-card__prompt-text">${escapeHtml(cw.headline || 'No summary yet.')}</p>
    </div>
    <p class="ac-card__reason">${reasonText}</p>
    <div class="ac-card__savings">
      <span class="ac-card__savings-value">${savingsValue}</span>
      <span class="ac-card__savings-label">${savingsLabel}</span>
    </div>
  </div>`;
}

function degradedAdvisorCard(result) {
  const notice = result && result.networkError
    ? "Couldn't reach the collector just now. The dashboard will keep trying."
    : 'The advisor is still looking at your sessions &mdash; check back soon.';
  return `<div class="ac-card ac-card--placeholder">
    <div class="ac-card__header"><span class="ac-card__model-tag">Coming soon</span></div>
    <div>
      <p class="ac-card__prompt-label">What this will do</p>
      <p class="ac-card__prompt-text">Look back over your Claude and Codex sessions and flag the ones where a cheaper model (Haiku instead of Opus, a Codex mini model instead of Sol) would have handled the work just as well.</p>
    </div>
    <p class="ac-card__reason">${notice} Each flagged session will show its first prompt, the reasoning behind the call, and roughly how much of your weekly limit it would have saved. A weekly habits report will summarize the top opportunities.</p>
  </div>`;
}

function formatWeekOf(weekStart) {
  if (!weekStart) return '';
  const dayStr = String(weekStart).slice(0, 10);
  const formatted = formatDay(dayStr);
  return formatted ? `Week of ${formatted}` : '';
}

// ---------------------------------------------------------------------
// Top opportunities — up to 5 advisor-card verdicts from currentWeek.topSessions
// ---------------------------------------------------------------------
function renderTopOpportunities(panel, result) {
  const mount = panel.querySelector('#dash-advisor-top');
  if (!mount) return;

  if (!result.ok || !result.data || !result.data.currentWeek) {
    mount.innerHTML = emptyState('Not available yet', 'The advisor is still looking at your sessions — check back soon.');
    return;
  }

  const cw = result.data.currentWeek;
  const totals = cw.totals || {};
  // Defensive: right-sized sessions should never appear here — the API is
  // expected to already exclude them, but savings_weighted > 0 is the honest
  // signal that a session was actually an opportunity.
  const sessions = Array.isArray(cw.topSessions)
    ? cw.topSessions.filter((s) => (s.savings_weighted || 0) > 0)
    : [];

  if (!sessions.length) {
    mount.innerHTML = (totals.classified || 0) > 0
      ? emptyState('Nothing stood out', 'Good news — no session this week looked over-provisioned.')
      : emptyState('Not enough data yet', 'Not enough classified sessions yet to spot opportunities.');
    return;
  }

  mount.innerHTML = sessions.slice(0, MAX_OPPORTUNITIES).map((s) => opportunityCard(s, totals)).join('');
}

function opportunityCard(s, totals) {
  const promptText = s.first_prompt
    ? `&ldquo;${escapeHtml(truncate(s.first_prompt, 260))}&rdquo;`
    : '(no prompt recorded)';
  const usedName = formatModelName(s.actual_model);
  const recName = formatModelName(s.recommended_model);
  const reasonsHtml = Array.isArray(s.reasons) && s.reasons.length
    ? s.reasons.map((r) => `<p class="ac-card__reason">${escapeHtml(r)}</p>`).join('')
    : '';
  const pct = deriveWeeklyPct(s.savings_weighted, totals);
  const savingsValue = pct != null
    ? `${formatTokens(s.savings_weighted)} tokens &middot; &asymp;${formatLimitPct(pct)}% of your weekly limit`
    : `${formatTokens(s.savings_weighted)} tokens`;
  const metaParts = [PROVIDER_LABELS[s.provider] || s.provider, s.project].filter(Boolean);

  return `<div class="ac-card" data-verdict="over-provisioned">
    <div class="ac-card__header">
      <span class="ac-card__model-tag">Used ${escapeHtml(usedName)}</span>
      <span class="ac-card__meta">${escapeHtml(metaParts.join(' · '))}</span>
    </div>
    <span class="ac-badge"><span class="ac-badge__dot"></span>${escapeHtml(recName)} would have handled this</span>
    <div>
      <p class="ac-card__prompt-label">First prompt</p>
      <p class="ac-card__prompt-text">${promptText}</p>
    </div>
    ${reasonsHtml}
    <div class="ac-card__savings">
      <span class="ac-card__savings-value">${savingsValue}</span>
      <span class="ac-card__savings-label">estimated savings, measured locally</span>
    </div>
  </div>`;
}

/** Approximates a per-session share of the weekly limit by scaling the
 * session's weighted savings against the week's total potential savings and
 * the week's overall (already-approximate) savings %. Only offered when both
 * inputs are present and non-zero — otherwise we just show tokens. */
function deriveWeeklyPct(savingsWeighted, totals) {
  const weekPct = totals && totals.savingsPctOfWeekly;
  const weekTotalSavings = totals && totals.potentialSavingsWeighted;
  if (weekPct == null || !weekTotalSavings || !savingsWeighted) return null;
  return (savingsWeighted / weekTotalSavings) * weekPct;
}

function truncate(str, max) {
  const s = String(str);
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

// ---------------------------------------------------------------------
// Last week's report — collapsed/secondary section, only shown when present
// ---------------------------------------------------------------------
function renderLastWeek(panel, result) {
  const wrap = panel.querySelector('#dash-advisor-lastweek-wrap');
  if (!wrap) return;

  const lastWeek = result.ok && result.data ? result.data.lastWeek : null;
  if (!lastWeek) {
    wrap.innerHTML = '';
    return;
  }

  const totals = lastWeek.totals || {};
  const frames = Array.isArray(lastWeek.topTimeFrames) ? lastWeek.topTimeFrames : [];
  const framesHtml = frames.length
    ? `<p class="dash-note">Your heaviest hours last week: ${frames.slice(0, 3)
        .map((f) => `${escapeHtml(f.label)} (&asymp;${Math.round((f.shareOfWeek || 0) * 100)}%)`)
        .join(', ')}.</p>`
    : '';
  const pct = totals.savingsPctOfWeekly;
  const pctSentence = pct != null
    ? `, about ${formatLimitPct(pct)}% of that week's limit could have been saved (approximate, measured locally)`
    : '';

  wrap.innerHTML = `<details class="dash-collapsible"${lastWeekExpanded ? ' open' : ''}>
    <summary class="dash-collapsible__summary">Last week's report</summary>
    <div class="dash-collapsible__body">
      <p class="dash-section__desc">${escapeHtml(lastWeek.headline || 'No summary recorded.')}</p>
      <p class="dash-note">${totals.sessions || 0} session${totals.sessions === 1 ? '' : 's'}, ${totals.overProvisioned || 0} could have used a lighter model${pctSentence}.</p>
      ${framesHtml}
    </div>
  </details>`;

  const details = wrap.querySelector('details');
  if (details) {
    details.addEventListener('toggle', () => { lastWeekExpanded = details.open; });
  }
}

// ---------------------------------------------------------------------
// /api/sessions — recent-sessions table (session-row styling)
// ---------------------------------------------------------------------
async function loadSessions(panel) {
  const url = `/api/sessions?days=${SESSIONS_DAYS}&limit=${SESSIONS_LIMIT}`;
  const result = await fetchJsonCached(url, { ttlMs: 45000 });
  if (!isStillActive(panel)) return;
  renderRecentSessions(panel, result);
}

function renderRecentSessions(panel, result) {
  const mount = panel.querySelector('#dash-advisor-recent');
  if (!mount) return;

  if (!result.ok || !result.data || !Array.isArray(result.data.sessions)) {
    mount.innerHTML = result.networkError
      ? emptyState("Can't reach the collector", 'The dashboard will keep trying every 30 seconds.')
      : emptyState('Not available yet', "Session history isn't available yet — check back once the advisor has finished landing.");
    return;
  }

  const sessions = [...result.data.sessions]
    .sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime())
    .slice(0, RECENT_ROWS);

  if (!sessions.length) {
    mount.innerHTML = emptyState('No sessions yet', `No sessions recorded yet in the last ${SESSIONS_DAYS} days.`);
    return;
  }

  mount.innerHTML = `<div class="sr-table">
    <div class="sr-head dash-advisor-row">
      <span>Project</span><span>When</span><span>Turns</span><span>Model</span><span>Verdict</span>
    </div>
    ${sessions.map(sessionRow).join('')}
  </div>`;
}

function sessionRow(s) {
  const when = formatResetAbsolute(s.started_at) || '—';
  const models = Object.entries(s.models || {})
    .sort((a, b) => (b[1] || 0) - (a[1] || 0))
    .map(([m]) => m);
  const modelsHtml = models.length
    ? models.slice(0, 2).map((m) => `<span class="sr-model-tag">${escapeHtml(formatModelName(m))}</span>`).join('')
      + (models.length > 2 ? `<span class="sr-model-tag">+${models.length - 2}</span>` : '')
    : `<span class="sr-model-tag">Unknown</span>`;

  return `<div class="sr-row dash-advisor-row">
    <span class="sr-project" title="${escapeHtml(s.project || '(no project)')}">${escapeHtml(s.project || '(no project)')}</span>
    <span class="sr-when">${escapeHtml(when)}</span>
    <span class="sr-tokens">${s.turns != null ? s.turns : '—'}</span>
    <span class="sr-models">${modelsHtml}</span>
    ${verdictChip(s.advisor)}
  </div>`;
}

function verdictChip(advisor) {
  const lowConfidence = !!(advisor && advisor.confidence === 'low');
  const note = lowConfidence ? ' <span class="adv-verdict-tag__note">(best guess)</span>' : '';
  if (!advisor) {
    return `<span class="adv-verdict-tag" data-verdict="unclassified">Unclassified</span>`;
  }
  if (advisor.right_sized) {
    return `<span class="adv-verdict-tag" data-verdict="right-sized">Right-sized${note}</span>`;
  }
  return `<span class="adv-verdict-tag" data-verdict="lighter">Could have been lighter${note}</span>`;
}
