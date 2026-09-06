// @ts-check
/**
 * Run view module for the Lane Planner page.
 *
 * Exposes a read-only live view of an active or completed parallel run tree:
 * - Run picker text field defaulting to <targetDocsDir>/runs/<planId>
 * - Refresh button and 60-second auto refresh while visible
 * - Lane strip with state color, model, review, and updated timestamps
 * - Last ten log titles
 * - Link to the published lane board
 *
 * Keyboard reachable, stacks cleanly down to 375 px width.
 * Plain Node compatible: all formatting helpers run without a DOM.
 */

export const KNOWN_STATES = ['planned', 'running', 'landed', 'reviewed', 'merged', 'deployed', 'blocked', 'unknown'];

/**
 * Accessible colors and borders for each lane state.
 */
export const STATE_STYLES = {
  planned: { bg: '#E4EAF0', text: '#16233A', border: '#7E93AC' },
  running: { bg: '#F6DCC9', text: '#241207', border: '#D9622B' },
  landed: { bg: '#D9EEE8', text: '#237567', border: '#237567' },
  reviewed: { bg: '#C2E6DC', text: '#165B4F', border: '#165B4F' },
  merged: { bg: '#B3DFD2', text: '#104B40', border: '#104B40' },
  deployed: { bg: '#A3D9C8', text: '#0A3B31', border: '#0A3B31' },
  blocked: { bg: '#F5DCDC', text: '#B23B3B', border: '#B23B3B' },
  unknown: { bg: '#E4EAF0', text: '#57697F', border: '#B9C6D6' },
};

/**
 * Escapes characters for safe inclusion in HTML.
 * @param {any} val
 * @returns {string}
 */
export function escapeHtml(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Returns the color scheme for a given lane state.
 * @param {string} state
 * @returns {{ bg: string, text: string, border: string }}
 */
export function stateStyle(state) {
  const normalized = String(state || '').toLowerCase();
  return STATE_STYLES[normalized] || STATE_STYLES.unknown;
}

/**
 * Derives default run tree path from target docs directory and plan id.
 * @param {string} targetDocsDir
 * @param {string} planId
 * @returns {string}
 */
export function formatRunTreePath(targetDocsDir, planId) {
  const cleanDocs = String(targetDocsDir || '').replace(/\/+$/, '');
  const cleanId = String(planId || '').trim();
  if (!cleanDocs && !cleanId) return '';
  if (!cleanDocs) return `runs/${cleanId}`;
  if (!cleanId) return cleanDocs;
  return `${cleanDocs}/runs/${cleanId}`;
}

/**
 * Inspects the document for existing plan identity inputs.
 * @returns {string}
 */
export function getDefaultRunTreePath() {
  if (typeof document === 'undefined') return '';
  const dirSelect = /** @type {HTMLSelectElement|null} */ (document.getElementById('target-dir-select'));
  const idInput = /** @type {HTMLInputElement|null} */ (document.getElementById('plan-id-input'));
  const docsDir = (dirSelect && dirSelect.value) || '/Users/anthony/Projects/docs';
  const planId = (idInput && idInput.value) || '';
  if (!planId) return '';
  return formatRunTreePath(docsDir, planId);
}

/**
 * Renders HTML for a single lane card.
 * @param {object} lane
 * @returns {string}
 */
export function renderLaneCardHtml(lane) {
  if (!lane || typeof lane !== 'object') return '';
  const id = escapeHtml(lane.id || 'Unknown');
  const title = escapeHtml(lane.title || '');
  const state = String(lane.state || 'unknown').toLowerCase();
  const style = stateStyle(state);
  const model = escapeHtml(lane.model || 'none');
  const review = escapeHtml(lane.review || 'pending');
  const updated = escapeHtml(lane.updated || 'unknown');
  const warning = lane.warning ? `<p class="lp-run-card__warning">${escapeHtml(lane.warning)}</p>` : '';

  return [
    `<article class="lp-run-card" data-lane-id="${id}" tabindex="0" aria-label="Lane ${id}: ${title || state}">`,
    '  <header class="lp-run-card__header">',
    `    <span class="lp-run-card__id">${id}</span>`,
    `    <span class="lp-run-card__state" style="background-color: ${style.bg}; color: ${style.text}; border: 1px solid ${style.border};">${escapeHtml(state)}</span>`,
    '  </header>',
    title ? `  <h3 class="lp-run-card__title">${title}</h3>` : '',
    '  <dl class="lp-run-card__meta">',
    '    <div class="lp-run-card__row"><dt>Model:</dt><dd>' + model + '</dd></div>',
    '    <div class="lp-run-card__row"><dt>Review:</dt><dd>' + review + '</dd></div>',
    '    <div class="lp-run-card__row"><dt>Updated:</dt><dd>' + updated + '</dd></div>',
    '  </dl>',
    warning,
    '</article>',
  ].filter(Boolean).join('\n');
}

/**
 * Renders HTML for the lane strip.
 * @param {any[]} lanes
 * @returns {string}
 */
export function renderLaneStripHtml(lanes) {
  if (!Array.isArray(lanes) || lanes.length === 0) {
    return '<p class="lp-run-view__empty">No lanes found in this run tree.</p>';
  }
  const cards = lanes.map(renderLaneCardHtml).join('\n');
  return `<div class="lp-run-strip" role="list" aria-label="Lanes in run">${cards}</div>`;
}

/**
 * Renders HTML for the last ten log titles.
 * @param {any[]} logs
 * @returns {string}
 */
export function renderLogsHtml(logs) {
  if (!Array.isArray(logs) || logs.length === 0) {
    return '<p class="lp-run-view__empty">No log entries found.</p>';
  }
  // Show up to the last 10 log entries, newest first:
  const recent = logs.slice(-10).reverse();
  const items = recent.map((log) => {
    const title = escapeHtml(log && (log.title || log.file) || 'untitled');
    const stamp = log && log.stamp ? `<time class="lp-run-log__stamp">${escapeHtml(log.stamp)}</time>` : '';
    const lane = log && log.laneId ? `<span class="lp-run-log__lane">${escapeHtml(log.laneId)}</span>` : '';
    return `    <li class="lp-run-log__item"><span class="lp-run-log__title">${title}</span> ${lane} ${stamp}</li>`;
  }).join('\n');

  return [
    '<div class="lp-run-logs">',
    '  <h3 class="lp-run-logs__heading">Recent logs (last 10)</h3>',
    '  <ul class="lp-run-logs__list">',
    items,
    '  </ul>',
    '</div>',
  ].join('\n');
}

/**
 * Renders HTML for the board link.
 * @param {string|null} board
 * @returns {string}
 */
export function renderBoardLinkHtml(board) {
  if (!board) {
    return '<p class="lp-run-view__board lp-run-view__board--none"><span>Lane board:</span> <em>Not published</em></p>';
  }
  const url = escapeHtml(board);
  return `<p class="lp-run-view__board"><span>Lane board:</span> <a href="${url}" target="_blank" rel="noopener noreferrer" class="lp-run-view__board-link">${url}</a></p>`;
}

/**
 * Renders HTML for the complete run view given run data.
 * @param {object|null} data
 * @param {object} [options]
 * @returns {string}
 */
export function renderRunViewHtml(data, options = {}) {
  const pathValue = escapeHtml((options && options.path) || (data && data.runTreePath) || '');
  const boardHtml = renderBoardLinkHtml(data && data.board);
  const lanesHtml = renderLaneStripHtml(data && data.lanes);
  const logsHtml = renderLogsHtml(data && data.logs);
  const statusMsg = options && options.error
    ? `<div class="lp-run-view__error" role="alert">${escapeHtml(options.error)}</div>`
    : '';

  return [
    '<div class="lp-run-view">',
    '  <div class="lp-run-view__head">',
    '    <h2 class="lp-run-view__title">Run status</h2>',
    '    <form class="lp-run-view__picker" onsubmit="return false;" role="search">',
    '      <label for="run-tree-path-input" class="lp-run-view__label">Run tree path</label>',
    `      <input type="text" id="run-tree-path-input" class="lp-run-view__input" value="${pathValue}" placeholder="/path/to/runs/<plan-id>" spellcheck="false" autocomplete="off">`,
    '      <button type="button" id="run-view-refresh-btn" class="lp-btn lp-btn--primary">Refresh</button>',
    '    </form>',
    '  </div>',
    statusMsg,
    boardHtml,
    lanesHtml,
    logsHtml,
    '</div>',
  ].filter(Boolean).join('\n');
}

/**
 * Default JSON fetcher using native fetch.
 * @param {string} url
 * @returns {Promise<any>}
 */
async function defaultFetchJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const msg = (data && data.error) || `HTTP ${res.status}`;
    const err = new Error(msg);
    // @ts-ignore
    err.status = res.status;
    // @ts-ignore
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Mounts the run view into container.
 * @param {HTMLElement|any} container
 * @param {object} [deps]
 * @returns {{ unmount: () => void, refresh: (newPath?: string) => Promise<void>, getPath: () => string, setPath: (p: string) => void }}
 */
export function mountRunView(container, deps = {}) {
  if (!container) {
    throw new Error('container element is required');
  }

  const fetchJson = deps.fetchJson || defaultFetchJson;
  const autoRefreshIntervalMs = deps.autoRefreshIntervalMs || 60000;
  let currentPath = deps.defaultPath != null ? String(deps.defaultPath) : getDefaultRunTreePath();
  let timerId = null;
  let isDestroyed = false;

  function render(data, error = null) {
    container.innerHTML = renderRunViewHtml(data, { path: currentPath, error });
    bindEvents();
  }

  async function refresh(targetPath) {
    if (isDestroyed) return;
    if (typeof targetPath === 'string') {
      currentPath = targetPath;
    } else {
      const input = container.querySelector ? container.querySelector('#run-tree-path-input') : null;
      if (input && input.value !== undefined) {
        currentPath = input.value.trim();
      }
    }

    if (!currentPath) {
      render(null, 'Enter a run tree path to inspect.');
      return;
    }

    try {
      const url = `/api/lane-planner/run?path=${encodeURIComponent(currentPath)}`;
      const data = await fetchJson(url);
      if (isDestroyed) return;
      render(data, null);
    } catch (err) {
      if (isDestroyed) return;
      const message = String((err && err.message) || err);
      render(null, `Failed to load run: ${message}`);
    }
  }

  function bindEvents() {
    const refreshBtn = container.querySelector ? container.querySelector('#run-view-refresh-btn') : null;
    if (refreshBtn && refreshBtn.addEventListener) {
      refreshBtn.addEventListener('click', () => {
        refresh();
      });
    }

    const input = container.querySelector ? container.querySelector('#run-tree-path-input') : null;
    if (input && input.addEventListener) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          refresh();
        }
      });
    }
  }

  // Initial render and load
  if (currentPath) {
    refresh(currentPath);
  } else {
    render(null, null);
  }

  // Auto refresh every 60 seconds while visible
  if (autoRefreshIntervalMs > 0 && typeof setInterval !== 'undefined') {
    timerId = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      refresh();
    }, autoRefreshIntervalMs);
  }

  function unmount() {
    isDestroyed = true;
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
    if (container) {
      container.innerHTML = '';
    }
  }

  return {
    unmount,
    refresh,
    getPath: () => currentPath,
    setPath: (p) => {
      currentPath = String(p || '');
      const input = container.querySelector ? container.querySelector('#run-tree-path-input') : null;
      if (input) input.value = currentPath;
    },
  };
}
