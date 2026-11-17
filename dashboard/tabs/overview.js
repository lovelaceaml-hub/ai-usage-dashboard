// @ts-check
/**
 * Overview tab: one card per provider with a limit gauge for every window
 * (ring variant — design/components/limit-gauge's compact multi-window
 * layout), a provider chip carrying live/stale state, and alert banners for
 * anything at or above the warning threshold.
 */
import {
  providerChip, limitGaugeRing, alertBanner, emptyState,
  formatAgo, formatCountdown, formatResetAbsolute, resetUrgency,
  PROVIDER_LABELS, PLAN_LABELS, escapeHtml,
} from '../lib.js';

// Preferred display order, then anything else (new/unlisted providers)
// alphabetically — so the grid never silently drops a provider the
// collector starts reporting.
const PROVIDER_ORDER = ['claude', 'codex', 'copilot', 'antigravity', 'gemini'];

function orderedProviders(providers) {
  const keys = Object.keys(providers || {});
  return keys.sort((a, b) => {
    const ia = PROVIDER_ORDER.indexOf(a);
    const ib = PROVIDER_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

export function renderOverview(panel, state) {
  if (!state.status && state.statusError) {
    panel.innerHTML = `<div class="empty-panel">
      <p class="empty-panel__title">Can't reach the collector</p>
      <p class="empty-panel__desc">${state.statusError} The dashboard will keep trying every 30 seconds.</p>
    </div>`;
    return;
  }
  if (!state.status) {
    panel.innerHTML = `<div class="empty-panel">
      <p class="empty-panel__title">Loading&hellip;</p>
      <p class="empty-panel__desc">Fetching the latest numbers from the collector.</p>
    </div>`;
    return;
  }

  const status = state.status;
  const age = Date.now() - Date.parse(status.generatedAt);
  const collectorFresh = Number.isFinite(age) && age >= -60000 && age <= 600000;
  const providers = Object.fromEntries(Object.entries(status.providers || {}).map(([name, data]) => [name, collectorFresh ? data : { ...data, stale: true }]));
  const alerts = Array.isArray(status.alerts) ? status.alerts : [];

  // Threshold alerts first (a problem), then resets landing within the hour
  // (relief). A maxed window that resets in 20 minutes deliberately shows
  // both — together they say "you're out, and it's nearly over".
  const bannersHtml = alerts.map((a) => renderAlert(a, providers)).join('')
    + renderResetSoonBanners(providers);

  const alertsHtml = bannersHtml
    ? `<div class="dash-section">
        <div class="dash-alerts">
          ${bannersHtml}
        </div>
      </div>`
    : '';

  const cardsHtml = `<div class="dash-grid">
    ${orderedProviders(providers).map((p) => renderProviderCard(p, providers[p])).join('')}
  </div>`;

  panel.innerHTML = `
    ${alertsHtml}
    <div class="dash-section">
      <h2 class="dash-section__title">At a glance</h2>
      <p class="dash-section__desc">How full each limit window is right now, straight from each provider's own usage data — never a local estimate.</p>
      ${cardsHtml}
    </div>
  `;
}

function renderAlert(alert, providers) {
  const provider = providers[alert.provider] || {};
  const window = (provider.windows || []).find((w) => w.key === alert.windowKey);
  const label = window ? window.label : alert.windowKey;
  const pct = window ? Math.round(window.utilization) : null;
  const level = alert.threshold >= 95 ? 'critical' : 'warning';
  const providerLabel = PROVIDER_LABELS[alert.provider] || alert.provider;
  const time = alert.firedAt ? new Date(alert.firedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
  return alertBanner({
    level,
    label: `${providerLabel} — ${label} limit${pct != null ? ` at ${pct}%` : ''}`,
    message: level === 'critical'
      ? `You're almost out of room on this window. Consider a lighter model or waiting for the reset.`
      : `Getting close to the limit on this window — worth keeping an eye on it.`,
    time,
  });
}

/** Banners for every live window whose reset lands within the hour — the
 * "relief is close" counterpart to the threshold alerts. Skipped for stale,
 * expired and suspect windows, whose reset times aren't trustworthy enough to
 * promise a time on. */
function renderResetSoonBanners(providers) {
  const out = [];
  for (const provider of orderedProviders(providers)) {
    const data = providers[provider];
    if (!data || data.stale) continue;
    for (const w of Array.isArray(data.windows) ? data.windows : []) {
      if (w.expired || w.suspect) continue;
      if (resetUrgency(w.resetsAt) !== 'soon') continue;
      const countdown = formatCountdown(w.resetsAt);
      if (!countdown) continue;
      const abs = formatResetAbsolute(w.resetsAt);
      out.push(alertBanner({
        level: 'info',
        label: `${PROVIDER_LABELS[provider] || provider} — ${w.label} resets soon`,
        message: `This window resets ${countdown}${abs ? ` (${abs})` : ''}.`,
      }));
    }
  }
  return out.join('');
}

function renderProviderCard(provider, data) {
  const label = PROVIDER_LABELS[provider] || provider;

  if (!data) {
    return `<div class="wc-card" data-provider="${provider}" data-state="no-data">
      <div class="wc-card__header">
        <p class="wc-card__title">${label}</p>
        <span class="wc-card__meta">Not set up</span>
      </div>
      <div class="wc-card__body">
        ${emptyState('No data yet', `${label} isn't turned on, or the collector hasn't reported yet.`)}
      </div>
    </div>`;
  }

  const planLabel = data.plan ? (PLAN_LABELS[data.plan] || data.plan) : null;
  const chip = providerChip(provider, { plan: planLabel, stale: !!data.stale });
  const windows = Array.isArray(data.windows) ? data.windows : [];

  let body;
  if (!data.ok && data.error) {
    body = `${emptyState("Couldn't check usage", `The last request failed: ${data.error}. Showing the most recent numbers below; we'll try again shortly.`)}
      ${windows.length ? `<div class="ring-grid">${windows.map((w) => limitGaugeRing({ label: w.label, pct: w.utilization, resetsAt: w.resetsAt, stale: true, expired: !!w.expired, suspect: !!w.suspect, limitReached: !!w.limitReached })).join('')}</div>` : ''}`;
  } else if (!windows.length) {
    body = emptyState('No data yet', `Haven't seen a usage reading for ${label} yet.`);
  } else {
    body = `<div class="ring-grid">${windows.map((w) => limitGaugeRing({ label: w.label, pct: w.utilization, resetsAt: w.resetsAt, stale: !!data.stale, expired: !!w.expired, suspect: !!w.suspect, limitReached: !!w.limitReached })).join('')}</div>`;
  }

  if (provider === 'copilot' && data.ok && !data.stale && data.creditUsage?.period === new Date().toISOString().slice(0, 7) && Date.parse(data.creditUsage.resetsAt) > Date.now()) {
    const c = data.creditUsage;
    const creditLine = c.remaining == null ? `${c.used} credits used; verify included allowance` : `${Math.round(c.remaining)} of ${c.allowance} credits remaining`;
    body += `<p>${escapeHtml(creditLine)}</p>`;
  }
  if (provider === 'copilot') body += `<p><a href="https://github.com/settings/copilot/features" target="_blank" rel="noopener">${data.ok ? 'Open Copilot billing' : 'Connect billing'}</a></p>`;
  const footerText = data.ok && !data.stale
    ? `Updated ${formatAgo(data.lastSuccessAt)}`
    : `Last successful check: ${data.lastSuccessAt ? formatAgo(data.lastSuccessAt) : 'never'}`;

  return `<div class="wc-card" data-provider="${provider}"${!data.ok ? ' data-state="error"' : ''}>
    <div class="wc-card__header">
      ${chip}
    </div>
    <div class="wc-card__body">
      ${body}
    </div>
    <div class="wc-card__footer"><span>${footerText}</span></div>
  </div>`;
}
