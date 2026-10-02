// @ts-check
/**
 * Dashboard bootstrap: theme toggle (Auto/Light/Dark, persisted), hash-based
 * tab routing, and a 30s status poll that re-renders whichever tab is active.
 * Vanilla JS ES modules, no build step, no framework.
 */
import { fetchJson, tabKeyForNavigation } from './lib.js';
import { renderOverview } from './tabs/overview.js';
import { renderClaude } from './tabs/claude.js';
import { renderCodex } from './tabs/codex.js';
import { renderAntigravity } from './tabs/antigravity.js';
import { renderHistory } from './tabs/history.js';
import { renderAdvisor } from './tabs/advisor.js';
import { renderResults } from './tabs/results.js';

const TABS = [
  { key: 'overview', label: 'Overview', render: renderOverview },
  { key: 'claude', label: 'Claude', provider: 'claude', render: renderClaude },
  { key: 'codex', label: 'Codex', provider: 'codex', render: renderCodex },
  { key: 'antigravity', label: 'Antigravity', provider: 'antigravity', render: renderAntigravity },
  { key: 'history', label: 'History', render: renderHistory },
  { key: 'advisor', label: 'Advisor', render: renderAdvisor },
  { key: 'results', label: 'Results', render: renderResults },
];
const STATUS_POLL_MS = 30000;

const state = {
  status: null,
  statusError: null,
  lastStatusAt: null,
};

// ---------------------------------------------------------------------
// Theme toggle — mirrors design/index.html exactly: data-theme on <html>,
// "Auto" clears the stamp so prefers-color-scheme decides, choice persisted.
// ---------------------------------------------------------------------
const THEME_KEY = 'ai-usage-dashboard:theme';

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  document.querySelectorAll('.theme-toggle button').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.getAttribute('data-set-theme') === (theme || '')));
  });
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY) || '';
  applyTheme(saved);
  document.querySelectorAll('.theme-toggle button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.getAttribute('data-set-theme') || '';
      localStorage.setItem(THEME_KEY, theme);
      applyTheme(theme);
      // Charts are canvas-drawn from resolved token colors, not live CSS —
      // re-render so a theme flip recolors them immediately instead of
      // waiting for the next 30s status poll.
      renderActiveTab();
    });
  });
}

// ---------------------------------------------------------------------
// Tab routing — hash-based (#overview, #claude, ...), ARIA tabs pattern
// matching design/components/tabs.
// ---------------------------------------------------------------------
let activeTabKey = 'overview';
let pendingTabFocusKey = null;

function tabFromHash() {
  const key = (location.hash || '').replace(/^#/, '');
  return TABS.some((t) => t.key === key) ? key : 'overview';
}

function renderTabList() {
  const list = document.getElementById('tab-list');
  if (!list) return;
  list.innerHTML = TABS.map((t) => {
    const selected = t.key === activeTabKey;
    const dot = t.provider ? '<span class="tb-item__dot"></span>' : '';
    const providerAttr = t.provider ? ` data-provider="${t.provider}"` : '';
    return `<button type="button" class="tb-item" role="tab" aria-selected="${selected}" id="tab-${t.key}" aria-controls="panel-${t.key}" tabindex="${selected ? 0 : -1}"${providerAttr} data-tab-key="${t.key}">${dot}${t.label}</button>`;
  }).join('');
  list.querySelectorAll('button[data-tab-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-tab-key');
      if (key && key !== activeTabKey) location.hash = key;
    });
    btn.addEventListener('keydown', (event) => {
      const nextKey = tabKeyForNavigation(
        activeTabKey,
        event.key,
        TABS.map((tab) => tab.key),
      );
      if (!nextKey) return;
      event.preventDefault();
      pendingTabFocusKey = nextKey;
      if (nextKey === activeTabKey) {
        document.getElementById(`tab-${nextKey}`)?.focus();
        pendingTabFocusKey = null;
      } else {
        location.hash = nextKey;
      }
    });
  });
}

function renderActiveTab() {
  // Selected by class, not id: the id is rewritten below to match the ARIA
  // tabs pattern (aria-controls="panel-<key>"), so looking it up by id would
  // break on the second render once it stops being "tab-panel".
  const panel = document.querySelector('.dash-panel');
  if (!panel) return;
  const tab = TABS.find((t) => t.key === activeTabKey) || TABS[0];
  panel.setAttribute('id', `panel-${tab.key}`);
  panel.setAttribute('aria-labelledby', `tab-${tab.key}`);
  try {
    tab.render(panel, state);
  } catch (err) {
    console.error(`[dashboard] tab "${tab.key}" failed to render`, err);
    panel.innerHTML = `<div class="empty-panel">
      <p class="empty-panel__title">This tab hit a snag</p>
      <p class="empty-panel__desc">Something went wrong showing this page. Try clicking another tab and back, or reload the dashboard.</p>
    </div>`;
  }
}

function onHashChange() {
  activeTabKey = tabFromHash();
  renderTabList();
  renderActiveTab();
  if (pendingTabFocusKey) {
    document.getElementById(`tab-${pendingTabFocusKey}`)?.focus();
    pendingTabFocusKey = null;
  }
}

// ---------------------------------------------------------------------
// Status polling — every 30s (matches the collector's statusWriteSec),
// re-renders the active tab so gauges/countdowns/alerts stay fresh. Never
// throws: a failed fetch just marks state.statusError and the tabs render
// their own "couldn't reach the collector" state.
// ---------------------------------------------------------------------
async function pollStatus() {
  const result = await fetchJson('/api/status');
  if (result.ok && result.data) {
    state.status = result.data;
    state.statusError = null;
  } else {
    state.statusError = result.networkError
      ? 'Could not reach the collector at 127.0.0.1:8990. Is it running?'
      : `The collector returned an error (status ${result.status}).`;
  }
  state.lastStatusAt = new Date();
  renderActiveTab();
}

function init() {
  initTheme();
  window.addEventListener('hashchange', onHashChange);
  activeTabKey = tabFromHash();
  renderTabList();
  pollStatus(); // first load renders as soon as data (or the error state) arrives
  setInterval(pollStatus, STATUS_POLL_MS);
}

init();
