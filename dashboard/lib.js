// @ts-check
/**
 * Shared helpers for the dashboard: fetch + tiny cache, formatting, and small
 * HTML-builder snippets that every tab reuses so markup stays consistent with
 * the design system (design/components/*). No framework, no build step.
 */

const ALERT_THRESHOLDS = { warning: 80, critical: 95 };

/** Fetches JSON without throwing on non-2xx (the API always returns a JSON
 * body, even for 404/501/500) — only a real network failure is "unreachable".
 * @param {string} url
 * @returns {Promise<{ok:boolean, status:number, data:any, networkError:boolean}>}
 */
export async function fetchJson(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, networkError: false };
  } catch (err) {
    return { ok: false, status: 0, data: null, networkError: true };
  }
}

const cache = new Map(); // url -> { at, promise }

/** Same as fetchJson but memoized for `ttlMs` so switching tabs back and
 * forth (or the 30s status poll re-rendering the active tab) doesn't refetch
 * slow-changing data like history/peak-hours on every render.
 * @param {string} url
 * @param {{ttlMs?: number}} [opts]
 */
export function fetchJsonCached(url, opts = {}) {
  const ttlMs = opts.ttlMs ?? 60000;
  const hit = cache.get(url);
  const now = Date.now();
  if (hit && now - hit.at < ttlMs) return hit.promise;
  const promise = fetchJson(url);
  cache.set(url, { at: now, promise });
  return promise;
}

/** ok < 80, warning >= 80, critical >= 95 — matches config.json alertThresholds
 * and the limit-gauge component's documented rule.
 * @param {number|null|undefined} pct
 */
export function statusFor(pct) {
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return 'unknown';
  if (pct >= ALERT_THRESHOLDS.critical) return 'critical';
  if (pct >= ALERT_THRESHOLDS.warning) return 'warning';
  return 'ok';
}

export function noteForStatus(status) {
  if (status === 'unknown') return 'Awaiting a current reading';
  if (status === 'critical') return 'Almost out — consider a lighter model';
  if (status === 'warning') return 'Nearing the limit';
  return 'Plenty of room left';
}

/** Human-friendly reset time: "today 10:00 PM", "tomorrow 6:03 PM",
 * "Tue 6:03 PM", or "Jul 22, 6:03 PM" for anything more than a week out.
 * @param {string|null|undefined} iso
 * @param {Date} [now]
 */
export function formatResetAbsolute(iso, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const timeStr = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfThat = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((startOfThat.getTime() - startOfToday.getTime()) / 86400000);
  if (diffDays === 0) return `today ${timeStr}`;
  if (diffDays === 1) return `tomorrow ${timeStr}`;
  if (diffDays === -1) return `yesterday ${timeStr}`;
  if (diffDays > 1 && diffDays < 7) {
    return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${timeStr}`;
  }
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${timeStr}`;
}

/** "in 2h 15m" / "in 40m" for a future ISO timestamp; null if already past or
 * missing so callers can omit the countdown.
 * @param {string|null|undefined} iso
 * @param {Date} [now]
 */
export function formatCountdown(iso, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0) return null;
  const hours = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  if (hours >= 24) return `in ${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return `in ${hours}h ${mins}m`;
  return `in ${mins}m`;
}

/** How close a reset has to be before the dashboard calls it out. */
export const RESET_SOON_MS = 60 * 60 * 1000;

/**
 * Returns the tab that should receive focus for the standard horizontal ARIA
 * tab-list keys. Keeping this pure makes the keyboard contract testable
 * without a browser DOM.
 * @param {string} currentKey
 * @param {string} pressedKey
 * @param {string[]} orderedKeys
 * @returns {string|null}
 */
export function tabKeyForNavigation(currentKey, pressedKey, orderedKeys) {
  if (!Array.isArray(orderedKeys) || orderedKeys.length === 0) return null;
  const currentIndex = orderedKeys.indexOf(currentKey);
  if (currentIndex < 0) return null;
  if (pressedKey === 'Home') return orderedKeys[0];
  if (pressedKey === 'End') return orderedKeys[orderedKeys.length - 1];
  if (pressedKey === 'ArrowRight') return orderedKeys[(currentIndex + 1) % orderedKeys.length];
  if (pressedKey === 'ArrowLeft') {
    return orderedKeys[(currentIndex - 1 + orderedKeys.length) % orderedKeys.length];
  }
  return null;
}

/** "soon" when a reset lands within RESET_SOON_MS, null when it is further
 * out, already past, or unknown. Drives the urgency colour on the countdown
 * chip and the Overview reset line, and the "resetting soon" banners.
 *
 * Deliberately returns nothing for a past reset: callers only ever render an
 * urgency alongside a live countdown, and formatCountdown is already null by
 * then, so a separate "expired" urgency would be unreachable styling.
 * @param {string|null|undefined} iso
 * @param {Date} [now]
 */
export function resetUrgency(iso, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0 || diffMs > RESET_SOON_MS) return null;
  return 'soon';
}

/** How long ago an ISO timestamp was, for "Updated 12s ago" footers.
 * @param {string|null|undefined} iso
 * @param {Date} [now]
 */
export function formatAgo(iso, now = new Date()) {
  if (!iso) return 'never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'never';
  const diffMs = Math.max(0, now.getTime() - d.getTime());
  const secs = Math.floor(diffMs / 1000);
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** Compact token count: 349000 -> "349k", 1700000 -> "1.7M", 800 -> "800". */
export function formatTokens(n) {
  if (n == null || Number.isNaN(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

/**
 * Known Codex ids use the standard full labels everywhere in the dashboard.
 * Keep this small browser-side mirror in sync with collector/lib/model-catalog.js;
 * status.json also carries the same labels for the menu-bar app.
 */
export const CODEX_MODEL_CATALOG = [
  { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
  { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
  { id: 'gpt-5.5', label: 'GPT-5.5' },
  { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
  { id: 'gpt-5.3-codex-spark', label: 'GPT-5.3 Codex Spark' },
  { id: 'codex-auto-review', label: 'Internal auto review' },
];
const CODEX_MODEL_LABELS = new Map(CODEX_MODEL_CATALOG.map((entry) => [entry.id, entry.label]));

/** Turns a raw model identifier into the standard or friendly display label. */
export function formatModelName(key) {
  if (!key || key === 'unknown') return 'Unknown model';
  if (CODEX_MODEL_LABELS.has(key)) return CODEX_MODEL_LABELS.get(key);
  let s = key;
  if (s.startsWith('claude-')) s = s.slice('claude-'.length);
  else if (s.startsWith('codex-')) s = s.slice('codex-'.length);
  else s = s.replace(/^gpt-/, 'GPT-');
  s = s.replace(/-\d{8,}$/, ''); // drop a trailing date-stamp suffix
  s = s.replace(/^(GPT-\d+(?:\.\d+)?)-(.+)$/, '$1 $2');
  s = s.replace(/-(\d+)-(\d+)$/, ' $1.$2'); // "opus-4-8" -> "opus 4.8"
  s = s.replace(/-(\d+)$/, ' $1'); // "fable-5" -> "fable 5"
  const gptPrefix = s.match(/^GPT-\d+(?:\.\d+)?\b/)?.[0] || '';
  const words = s
    .replace(gptPrefix, '')
    .split(/[\s-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return gptPrefix ? `${gptPrefix}${words ? ` ${words}` : ''}` : words;
}

export function formatDay(dayStr) {
  // dayStr is YYYY-MM-DD local
  const [y, m, d] = dayStr.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export const PROVIDER_LABELS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', antigravity: 'Antigravity' };
export const PLAN_LABELS = { max: 'Max', plus: 'Plus', pro: 'Pro' };

/** A provider-chip <span>, matching design/components/provider-chip. */
export function providerChip(provider, { plan, stale, compact } = {}) {
  const cls = compact ? 'pc-chip pc-chip--sm' : 'pc-chip';
  const staleAttr = stale ? ' data-stale="true"' : '';
  const planHtml = !compact && plan
    ? `<span class="pc-plan">${escapeHtml(plan)}</span>`
    : '';
  const statusHtml = !compact
    ? `<span class="pc-status" data-state="${stale ? 'stale' : 'ok'}" title="${stale ? 'No recent read' : 'Live'}"></span>`
    : '';
  return `<span class="${cls}" data-provider="${provider}"${staleAttr}>
    <span class="pc-chip__dot"></span>
    <span class="pc-chip__name">${escapeHtml(PROVIDER_LABELS[provider] || provider)}</span>
    ${planHtml}${statusHtml}
  </span>`;
}

/** True when a window's reset moment has already passed — its percentage
 * belongs to a finished limit period and must not be shown as current.
 * Recomputed client-side too, so an open page goes honest the moment the
 * reset passes rather than waiting for the next collector read.
 * @param {string|null|undefined} resetsAt
 * @param {boolean|undefined} expiredFlag  the collector's own verdict, if present
 */
export function isExpiredWindow(resetsAt, expiredFlag) {
  if (expiredFlag) return true;
  if (!resetsAt) return false;
  const t = new Date(resetsAt).getTime();
  return !Number.isNaN(t) && t <= Date.now();
}

/** One .lg-bar (full-width gauge) block. `models`, when present and
 * non-empty, renders a row of chips underneath naming which models share
 * this window's quota (e.g. Antigravity's pooled buckets) — omitted
 * entirely for providers that don't send it (Claude, Codex). */
export function limitGaugeBar({ label, pct, resetsAt, stale, expired, suspect, limitReached, models }) {
  const isExpired = isExpiredWindow(resetsAt, expired);
  // Suspect: the collector's own utilization-frozen-while-usage-continued verdict
  // (see status-writer.js detectSuspectWindows). Never presented as current, same as
  // expired — but only when the window isn't already expired.
  const isSuspect = !isExpired && !!suspect;
  if (stale || limitReached || isExpired || isSuspect || !Number.isFinite(pct) || pct < 0 || pct > 100 || (resetsAt && !Number.isFinite(Date.parse(resetsAt)))) pct = null;
  const status = statusFor(pct);
  const pctText = pct == null ? '–%' : `${Math.round(pct)}%`;
  const width = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const resetAbs = formatResetAbsolute(resetsAt);
  // The countdown chip only ever shows for a genuinely live window — never
  // fabricated for expired, suspect (frozen-official-number), or stale
  // (couldn't reach the provider) windows.
  const countdown = pct != null ? formatCountdown(resetsAt) : null;
  const resetText = isExpired
    ? (resetAbs ? `Window reset ${resetAbs}` : 'Window reset')
    : resetAbs
    ? `${stale ? 'As of' : 'Resets'} ${resetAbs}`
    : (stale ? 'No recent read' : 'No reset time yet');
  const note = isExpired
    ? 'Awaiting a fresh reading'
    : isSuspect
    ? 'Official number looks stuck — awaiting fresh data'
    : stale
    ? "Couldn't reach just now"
    : noteForStatus(status);
  const modelsHtml = Array.isArray(models) && models.length
    ? `<div class="lg-bar__models">${models.map((m) => `<span class="lg-bar__model-chip">${escapeHtml(m)}</span>`).join('')}</div>`
    : '';
  // Within the hour the chip switches to the warning tokens — relief is close
  // enough to plan around. Colour is never the only signal; the chip still
  // spells out "Resets in 34m".
  const urgency = countdown ? resetUrgency(resetsAt) : null;
  const countdownChipHtml = countdown
    ? `<span class="lg-bar__countdown-chip"${urgency ? ` data-urgency="${urgency}"` : ''}>${escapeHtml(`Resets ${countdown}`)}</span>`
    : '';
  return `<div class="lg-bar" data-status="${status}"${stale ? ' data-stale="true"' : ''}>
    <div class="lg-bar__row">
      <span class="lg-bar__label">${escapeHtml(label)}</span>
      <div class="lg-bar__value-group">
        <span class="lg-bar__value">${pctText}</span>
        ${countdownChipHtml}
      </div>
    </div>
    <div class="lg-bar__track"><div class="lg-bar__fill" style="width:${width}%"></div></div>
    <div class="lg-bar__footer">
      <span class="lg-bar__reset">${resetText}</span>
      <span class="lg-bar__note">${escapeHtml(note)}</span>
    </div>
    ${modelsHtml}
  </div>`;
}

/** One .lg-ring-group (compact ring + meta) block for the Overview grid. */
export function limitGaugeRing({ label, pct, resetsAt, stale, expired, suspect, limitReached }) {
  const isExpired = isExpiredWindow(resetsAt, expired);
  // See limitGaugeBar's isSuspect comment — same verdict, ring layout just has no
  // separate note field so it takes over the reset-line text instead.
  const isSuspect = !isExpired && !!suspect;
  if (stale || limitReached || isExpired || isSuspect || !Number.isFinite(pct) || pct < 0 || pct > 100 || (resetsAt && !Number.isFinite(Date.parse(resetsAt)))) pct = null;
  const status = statusFor(pct);
  const pctText = pct == null ? '–%' : `${Math.round(pct)}%`;
  const r = 27;
  const circumference = 2 * Math.PI * r;
  const clamped = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const offset = circumference * (1 - clamped / 100);
  const resetAbs = formatResetAbsolute(resetsAt);
  const resetText = isExpired
    ? (resetAbs ? `window reset ${resetAbs}` : 'window reset')
    : isSuspect
    ? 'awaiting fresh data'
    : resetAbs
    ? `${stale ? 'as of' : 'resets'} ${resetAbs}`
    : 'no data yet';
  // Same within-the-hour emphasis as the bar variant, but only for a window
  // whose reset time we actually trust right now.
  const ringUrgency = pct != null ? resetUrgency(resetsAt) : null;
  return `<div class="lg-ring-group">
    <div class="lg-ring" data-status="${status}"${stale ? ' data-stale="true"' : ''}>
      <svg viewBox="0 0 64 64">
        <circle class="lg-ring__track" cx="32" cy="32" r="${r}"/>
        <circle class="lg-ring__fill" cx="32" cy="32" r="${r}" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>
      </svg>
      <div class="lg-ring__value">${pctText}</div>
    </div>
    <div class="lg-ring-meta"><span class="lg-ring-meta__label">${escapeHtml(label)}</span><span class="lg-ring-meta__reset"${ringUrgency ? ` data-urgency="${ringUrgency}"` : ''}>${escapeHtml(resetText)}</span></div>
  </div>`;
}

/** Plain (single-hue) .mb-list of .mb-row bars, sorted desc by value. */
export function modelBarList(rows, formatValue = formatTokens) {
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  const max = sorted.length ? sorted[0].value : 0;
  return `<div class="mb-list">${sorted
    .map((r) => {
      const width = max > 0 ? Math.max(2, (r.value / max) * 100) : 0;
      return `<div class="mb-row">
        <span class="mb-row__label" title="${escapeHtml(r.label)}">${escapeHtml(r.label)}</span>
        <div class="mb-row__track"><div class="mb-row__fill" style="width:${width}%"></div></div>
        <span class="mb-row__value">${escapeHtml(formatValue(r.value))}</span>
      </div>`;
    })
    .join('')}</div>`;
}

/** An alert-banner block. level: warning|critical|info */
export function alertBanner({ level, label, message, time }) {
  const levelWord = level === 'critical' ? 'Critical' : level === 'warning' ? 'Warning' : 'Info';
  return `<div class="ab-banner" data-level="${level}">
    <span class="ab-banner__dot"></span>
    <div class="ab-banner__body">
      <div class="ab-banner__head">
        <span class="ab-banner__level">${levelWord}</span>
        <span class="ab-banner__label">${escapeHtml(label)}</span>
        ${time ? `<span class="ab-banner__time">${escapeHtml(time)}</span>` : ''}
      </div>
      <p class="ab-banner__message">${escapeHtml(message)}</p>
    </div>
  </div>`;
}

/** A wc-card "no data yet" empty body, matching window-card's no-data state. */
export function emptyState(title, desc) {
  return `<div class="wc-empty">
    <span class="wc-empty__dot"></span>
    <div>
      <p class="wc-empty__title">${escapeHtml(title)}</p>
      <p class="wc-empty__desc">${escapeHtml(desc)}</p>
    </div>
  </div>`;
}
