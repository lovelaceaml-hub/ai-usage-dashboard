// @ts-check
/**
 * Advisor tab — real data from /api/advisor and /api/sessions (Phase 4).
 * Shows the latest weekly habits report, the trailing week's savings summary,
 * "worth a second look" verdict cards (advisor-card component), and a recent
 * sessions table with tier tags (session-row component).
 *
 * Savings percentages are approximate by design (calibrated weekly against
 * the provider's own reported limit %) and are labeled as such. All token
 * counts here are measured locally — the hard display rule.
 */
import {
  fetchJsonCached,
  formatTokens,
  formatModelName,
  formatResetAbsolute,
  formatAgo,
  emptyState,
  escapeHtml,
  PROVIDER_LABELS,
} from '../lib.js';

const ADVISOR_DAYS = 7;
const SESSIONS_DAYS = 14;
const SESSIONS_SHOWN = 15;

export function renderAdvisor(panel) {
  panel.innerHTML = `
    <div class="dash-section">
      <h2 class="dash-section__title">Advisor</h2>
      <p class="dash-section__desc">Tells you when a lighter model would have done the job just as well. Verdicts are simple, explainable rules over your own sessions — nothing leaves this Mac, and the thresholds are tunable in config.json.</p>
      <div id="advisor-content"><p class="dash-note">Loading&hellip;</p></div>
    </div>
  `;
  loadAdvisor(panel);
}

async function loadAdvisor(panel) {
  const mount = panel.querySelector('#advisor-content');
  if (!mount) return;

  const [advisorRes, sessionsRes] = await Promise.all([
    fetchJsonCached(`/api/advisor?days=${ADVISOR_DAYS}`, { ttlMs: 60000 }),
    fetchJsonCached(`/api/sessions?days=${SESSIONS_DAYS}&limit=${SESSIONS_SHOWN}`, { ttlMs: 60000 }),
  ]);
  if (!panel.isConnected || !mount.isConnected) return;

  if (!advisorRes.ok) {
    if (advisorRes.status === 501 || advisorRes.status === 404) {
      mount.innerHTML = emptyState(
        'The advisor engine is not running yet',
        'The collector daemon is running an older version. Restart it (or use the launch.json entry) and this tab will fill in.'
      );
    } else if (advisorRes.networkError) {
      mount.innerHTML = emptyState(
        "Couldn't reach the collector",
        'The collector at 127.0.0.1:8990 did not answer. Is it running?'
      );
    } else {
      mount.innerHTML = emptyState(
        'The advisor hit a snag',
        `The collector returned an error (status ${advisorRes.status}). Check data/collector.log.`
      );
    }
    return;
  }

  const advisor = advisorRes.data || {};
  const sessions =
    sessionsRes.ok && sessionsRes.data && Array.isArray(sessionsRes.data.sessions)
      ? sessionsRes.data.sessions
      : [];

  mount.innerHTML = [
    weeklyReportHtml(advisor.weekly),
    summaryHtml(advisor),
    verdictCardsHtml(advisor),
    sessionsTableHtml(sessions),
    `<p class="dash-note" style="margin-top: var(--space-4);">Verdicts and savings are heuristic estimates measured locally. Savings percentages are approximate, calibrated against each provider's own weekly limit readings.</p>`,
  ].join('');
}

// ---------------------------------------------------------------------
// Weekly habits report (latest stored Sunday report)
// ---------------------------------------------------------------------
function weeklyReportHtml(weekly) {
  if (!weekly || !weekly.headline) {
    return `<div class="dash-card" style="margin-bottom: var(--space-5);">
      <p class="dash-section__desc" style="margin:0;">No weekly report yet — the first one is generated on Sunday for the week just ended.</p>
    </div>`;
  }
  const range = `${formatWeekDay(weekly.weekStart)} &ndash; ${formatWeekDay(weekly.weekEnd)}`;
  const frames = [];
  for (const [name, p] of Object.entries(weekly.providers || {})) {
    for (const f of (p.topTimeFrames || []).slice(0, 2)) {
      frames.push(
        `<div class="ph-stat-row"><span class="ph-stat-row__label">${escapeHtml(PROVIDER_LABELS[name] || name)} &middot; ${escapeHtml(f.label)}</span><span class="ph-stat-row__value">${Math.round((f.shareOfWeek || 0) * 100)}% of the week</span></div>`
      );
    }
  }
  return `<div class="dash-card" style="margin-bottom: var(--space-5);">
    <div class="ac-card__header" style="margin-bottom: var(--space-3);">
      <span class="ac-card__model-tag">Weekly report</span>
      <span class="ac-card__meta">${range}</span>
    </div>
    <p style="margin:0; font-size: var(--text-md-size); line-height: var(--text-md-lh); color: var(--text-primary);">${escapeHtml(weekly.headline)}</p>
    ${frames.length ? `<div style="margin-top: var(--space-3);"><p class="ac-card__prompt-label">Top time frames that week</p>${frames.join('')}</div>` : ''}
  </div>`;
}

function formatWeekDay(dayStr) {
  if (!dayStr) return '';
  const [y, m, d] = String(dayStr).split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------------
// Trailing-week summary line
// ---------------------------------------------------------------------
function summaryHtml(advisor) {
  const s = advisor.summary;
  if (!s) return '';
  if (!s.classifiedCount) {
    return `<p class="dash-section__desc" style="margin-bottom: var(--space-5);">No sessions big enough to judge in the last ${advisor.days} days yet — verdicts appear once sessions reach a couple of turns.</p>`;
  }
  let savingsPhrase = 'nothing worth flagging';
  if (s.overProvisionedCount > 0 && s.totalSavings > 0) {
    const pct = combinedSavingsPct(advisor);
    savingsPhrase = `about ${formatTokens(s.totalSavings)} weighted tokens${pct != null ? ` (&asymp;${pct}% of a weekly limit, approximate)` : ''} could have been saved with lighter models`;
  }
  return `<p class="dash-section__desc" style="margin-bottom: var(--space-5);">Last ${advisor.days} days: ${s.classifiedCount} ${s.classifiedCount === 1 ? 'session' : 'sessions'} classified, ${s.overProvisionedCount} flagged &mdash; ${savingsPhrase}.</p>`;
}

/** Savings as % of the weekly limit, only when a single provider dominates the
 * flagged savings (mixing two providers' limit percentages would be meaningless). */
function combinedSavingsPct(advisor) {
  const byProvider = {};
  for (const sess of advisor.topSessions || []) {
    if (!sess.advisor) continue;
    byProvider[sess.provider] = (byProvider[sess.provider] || 0) + sess.advisor.savings;
  }
  const providers = Object.keys(byProvider);
  if (providers.length !== 1) return null;
  const cal = advisor.summary && advisor.summary.calibration
    ? advisor.summary.calibration[providers[0]]
    : null;
  if (!cal || !(cal.weightedPerPct > 0)) return null;
  return Math.round(((advisor.summary.totalSavings || 0) / cal.weightedPerPct) * 10) / 10;
}

// ---------------------------------------------------------------------
// "Worth a second look" — advisor-card grid
// ---------------------------------------------------------------------
function verdictCardsHtml(advisor) {
  const flagged = (advisor.topSessions || []).filter((s) => s.advisor);
  if (!flagged.length) {
    return `<div class="ac-card" data-verdict="justified" style="margin-bottom: var(--space-6);">
      <span class="ac-badge"><span class="ac-badge__dot"></span>All right-sized</span>
      <p class="ac-card__reason">No over-provisioned sessions in the last ${advisor.days} days — your model choices matched the work.</p>
    </div>`;
  }

  const cards = flagged.slice(0, 6).map((s) => {
    const a = s.advisor;
    const cal = advisor.summary && advisor.summary.calibration
      ? advisor.summary.calibration[s.provider]
      : null;
    const pct = cal && cal.weightedPerPct > 0
      ? Math.round((a.savings / cal.weightedPerPct) * 10) / 10
      : null;
    const savingsValue = pct != null
      ? `&asymp;${pct}% of your weekly limit`
      : `&asymp;${formatTokens(a.savings)} weighted tokens`;
    const when = formatResetAbsolute(s.startedAt);
    const prompt = s.firstPrompt
      ? `&ldquo;${escapeHtml(s.firstPrompt)}&rdquo;`
      : `<span style="color: var(--text-muted);">(first prompt not captured for this session)</span>`;
    return `<div class="ac-card" data-verdict="over-provisioned">
      <div class="ac-card__header">
        <span class="ac-card__model-tag">Used ${escapeHtml(formatModelName(a.actualModel))}</span>
        <span class="ac-card__meta">${escapeHtml(s.project || '(no project)')}${when ? ` &middot; ${escapeHtml(when)}` : ''}</span>
      </div>
      <span class="ac-badge"><span class="ac-badge__dot"></span>${escapeHtml(formatModelName(a.recommendedModel))} would have handled this</span>
      <div>
        <p class="ac-card__prompt-label">First prompt</p>
        <p class="ac-card__prompt-text">${prompt}</p>
      </div>
      <p class="ac-card__reason">${escapeHtml((a.reasons && a.reasons[0]) || '')}${a.confidence !== 'high' ? ` <span style="color: var(--text-muted);">(${a.confidence} confidence)</span>` : ''}</p>
      <div class="ac-card__savings">
        <span class="ac-card__savings-value">${savingsValue}</span>
        <span class="ac-card__savings-label">estimated savings</span>
      </div>
    </div>`;
  });

  return `<div class="dash-section" style="margin-bottom: var(--space-6);">
    <h3 class="dash-section__title" style="font-size: var(--text-lg-size);">Worth a second look</h3>
    <p class="dash-section__desc" style="margin-bottom: var(--space-4);">Sessions where a lighter model would very likely have done the same job.</p>
    <div class="dash-grid">${cards.join('')}</div>
  </div>`;
}

// ---------------------------------------------------------------------
// Recent sessions table (session-row component)
// ---------------------------------------------------------------------
function sessionsTableHtml(sessions) {
  if (!sessions.length) {
    return emptyState(
      'No sessions recorded yet',
      'Sessions appear here as the collector ingests Claude and Codex transcripts.'
    );
  }
  const rows = sessions.map((s) => {
    const models = Object.keys(s.models || {})
      .map((m) => `<span class="sr-model-tag">${escapeHtml(formatModelName(m))}</span>`)
      .join('');
    const tier = s.advisor ? s.advisor.adequateTier : null;
    const tierHtml = tier
      ? `<span class="tier-tag" data-tier="${tier.toLowerCase()}" title="${escapeHtml((s.advisor.reasons && s.advisor.reasons[0]) || '')}">${tier}</span>`
      : `<span class="ac-card__meta" title="Too small to classify">&ndash;</span>`;
    const when = formatResetAbsolute(s.startedAt) || formatAgo(s.startedAt);
    return `<div class="sr-row">
      <span class="sr-project" title="${escapeHtml(s.project || '')}">${escapeHtml(s.project || '(no project)')}</span>
      <span class="sr-when">${escapeHtml(capitalize(when))}</span>
      <span class="sr-models">${models || '<span class="ac-card__meta">&ndash;</span>'}</span>
      <span class="sr-tokens">${formatTokens(s.output)}</span>
      ${tierHtml}
    </div>`;
  });
  return `<div class="dash-section">
    <h3 class="dash-section__title" style="font-size: var(--text-lg-size);">Recent sessions</h3>
    <p class="dash-section__desc" style="margin-bottom: var(--space-4);">Output tokens are measured locally. The tier is the advisor's call on what the session needed: T1 light, T2 mid, T3 top.</p>
    <div class="dash-card" style="padding: var(--space-2) var(--space-4);">
      <div class="sr-table">
        <div class="sr-head">
          <span>Project</span><span>When</span><span>Models</span><span>Output</span><span>Tier</span>
        </div>
        ${rows.join('')}
      </div>
    </div>
  </div>`;
}

function capitalize(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}
