// @ts-check
/**
 * Run view module for the Lane Planner page.
 *
 * Exposes a read-only live view of an active or completed parallel run tree:
 * - Run picker text field defaulting to <targetDocsDir>/runs/<planId>
 * - Refresh button and 60-second auto refresh while visible
 * - Lane strip with state color, model, review, and updated timestamps
 * - Last ten log titles
 * - Link to the published lane board (only ever rendered as a clickable
 *   link when it is an https URL)
 *
 * Every dynamic value (lane title, model, log title, board URL, error
 * text, ...) is written through textContent on elements this module
 * creates itself with document.createElement - never through innerHTML.
 * Nothing here ever assigns a string built from run-tree data to
 * .innerHTML, so a lane title or log title containing markup (or a
 * literal <script> tag) can never inject an element into the page; it
 * only ever renders as inert text.
 *
 * Keyboard reachable, stacks cleanly down to 375 px width. Ships its own
 * scoped styles (every class prefixed lp-run-) via one injected <style>
 * element; it never touches dashboard/lane-planner/style.css.
 *
 * Plain Node compatible: mountRunView needs only a document reachable via
 * container.ownerDocument (or the global `document` in a browser), so it
 * can be exercised in tests against a minimal DOM stub with no real
 * browser involved.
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
 * Returns the color scheme for a given lane state.
 * @param {string} state
 * @returns {{ bg: string, text: string, border: string }}
 */
export function stateStyle(state) {
  const normalized = String(state || '').toLowerCase();
  return STATE_STYLES[normalized] || STATE_STYLES.unknown;
}

/**
 * Derives a default run tree path from a target docs directory and plan id.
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
 * Inspects the document for existing plan identity inputs (the same page
 * fields the plan-builder side of the Lane Planner page fills in) to guess
 * a starting run tree path. Returns '' when there is nothing to go on.
 * @param {Document|any} [doc]
 * @returns {string}
 */
export function getDefaultRunTreePath(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d || typeof d.getElementById !== 'function') return '';
  const dirSelect = /** @type {HTMLSelectElement|null} */ (d.getElementById('target-dir-select'));
  const idInput = /** @type {HTMLInputElement|null} */ (d.getElementById('plan-id-input'));
  const docsDir = (dirSelect && dirSelect.value) || '/Users/anthony/Projects/docs';
  const planId = (idInput && idInput.value) || '';
  if (!planId) return '';
  return formatRunTreePath(docsDir, planId);
}

const STYLE_ELEMENT_ID = 'lp-run-view-styles';

// Every selector here is prefixed lp-run- so this module's own rules can
// never collide with style.css's. The input, button, and error controls do
// read style.css's shared --surface/--ink/--border/--border-strong/--danger/
// --danger-soft custom properties (set on :root, and re-set for both the
// explicit data-theme="dark" toggle and the prefers-color-scheme: dark
// media query) so their colors track the active theme instead of falling
// back to unstyled, theme-blind user-agent form control colors (completion
// review finding H1, 2026-09-06: a white input with near-white ink, an
// invisible Refresh label, and low-contrast error text in the dark theme).
// This still never edits or duplicates style.css itself - only the token
// names are shared, and the host page (index.html) is what actually loads
// style.css and defines them.
const STYLES = `
.lp-run-view { display: flex; flex-direction: column; gap: 0.75rem; font: inherit; }
.lp-run-view__head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; }
.lp-run-view__title { margin: 0; font-size: 1.05rem; }
.lp-run-view__picker { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
.lp-run-view__label { font-size: 0.85rem; color: inherit; }
.lp-run-view__input { flex: 1 1 16rem; min-width: 0; padding: 0.35rem 0.5rem; background: var(--surface); color: var(--ink); border: 1px solid var(--border); border-radius: 4px; }
.lp-run-btn { padding: 0.35rem 0.75rem; cursor: pointer; background: var(--surface); color: var(--ink); border: 1px solid var(--border-strong); border-radius: 4px; }
.lp-run-btn--primary { font-weight: 600; }
.lp-run-view__error { border: 1px solid var(--danger); background: var(--danger-soft); color: var(--danger); padding: 0.5rem 0.75rem; border-radius: 4px; }
.lp-run-view__board { margin: 0; }
/* Round 4 finding M3 (2026-09-06 completion review): this rule used to
   set word-break only, so the link fell through to the page's plain
   default anchor color (style.css's bare "a" rule, --accent) - 3.66:1
   against the light --surface, below the 4.5:1 normal-text minimum.
   --ink-muted is the same token .lp-back-link already uses for its own
   link text, and it clears 4.5:1 in both themes (light: 5.63:1 against
   --surface; dark: 7.11:1), so it is reused here rather than inventing
   a third link color. text-decoration is set explicitly (rather than
   left to default) since the link no longer stands out by color alone
   next to its "Lane board: " label, which shares the page's own --ink
   color. */
.lp-run-view__board-link { word-break: break-all; color: var(--ink-muted); text-decoration: underline; }
.lp-run-view__board-link:hover { color: var(--ink); }
.lp-run-view__empty { opacity: 0.75; font-style: italic; }
.lp-run-strip { display: flex; flex-wrap: wrap; gap: 0.75rem; }
.lp-run-card { border-radius: 6px; padding: 0.6rem 0.75rem; min-width: 12rem; flex: 1 1 12rem; border: 1px solid currentColor; }
.lp-run-card__header { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.lp-run-card__id { font-weight: 700; }
.lp-run-card__state { padding: 0.1rem 0.5rem; border-radius: 999px; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.03em; }
.lp-run-card__title { margin: 0.35rem 0 0; font-size: 0.95rem; }
.lp-run-card__meta { margin: 0.35rem 0 0; display: grid; gap: 0.15rem; }
.lp-run-card__row { display: flex; gap: 0.35rem; font-size: 0.8rem; }
.lp-run-card__row dt { font-weight: 600; margin: 0; }
.lp-run-card__row dd { margin: 0; }
.lp-run-card__warning { color: var(--danger); font-size: 0.8rem; margin: 0.35rem 0 0; }
.lp-run-logs__heading { margin: 0 0 0.35rem; font-size: 0.9rem; }
.lp-run-logs__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.25rem; }
.lp-run-log__item { display: flex; gap: 0.5rem; align-items: baseline; font-size: 0.85rem; flex-wrap: wrap; }
.lp-run-log__lane { opacity: 0.75; }
.lp-run-log__stamp { opacity: 0.6; font-size: 0.75rem; }

@media (max-width: 375px) {
  .lp-run-view__head { flex-direction: column; align-items: stretch; }
  .lp-run-view__picker { flex-direction: column; align-items: stretch; }
  .lp-run-view__input { flex: 1 1 auto; }
  .lp-run-strip { flex-direction: column; }
  .lp-run-card { flex: 1 1 auto; }
}
`;

/**
 * Injects this module's scoped stylesheet into the document's <head>
 * exactly once (safe to call from every mountRunView call).
 * @param {Document|any} doc
 */
function ensureStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ELEMENT_ID)) return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ELEMENT_ID;
  styleEl.textContent = STYLES;
  const head = doc.head || (typeof doc.getElementsByTagName === 'function' ? doc.getElementsByTagName('head')[0] : null);
  if (head && typeof head.appendChild === 'function') {
    head.appendChild(styleEl);
  } else if (doc.body && typeof doc.body.appendChild === 'function') {
    doc.body.appendChild(styleEl);
  }
}

/**
 * Removes every child of a node.
 * @param {any} el
 */
function clear(el) {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/**
 * Builds one lane card element. Every dynamic field is written through
 * textContent; nothing here is ever assigned to innerHTML.
 * @param {Document|any} doc
 * @param {any} lane
 * @returns {any}
 */
export function buildLaneCard(doc, lane) {
  const id = (lane && lane.id) || 'Unknown';
  const title = (lane && lane.title) || '';
  const state = String((lane && lane.state) || 'unknown').toLowerCase();
  const style = stateStyle(state);

  const card = doc.createElement('article');
  card.className = 'lp-run-card';
  card.setAttribute('tabindex', '0');
  card.setAttribute('role', 'listitem');
  card.setAttribute('aria-label', `Lane ${id}: ${title || state}`);
  if (card.dataset) card.dataset.laneId = String(id);
  else card.setAttribute('data-lane-id', String(id));

  const header = doc.createElement('header');
  header.className = 'lp-run-card__header';

  const idSpan = doc.createElement('span');
  idSpan.className = 'lp-run-card__id';
  idSpan.textContent = id;
  header.appendChild(idSpan);

  const stateSpan = doc.createElement('span');
  stateSpan.className = 'lp-run-card__state';
  stateSpan.textContent = state;
  stateSpan.style.backgroundColor = style.bg;
  stateSpan.style.color = style.text;
  stateSpan.style.border = `1px solid ${style.border}`;
  header.appendChild(stateSpan);

  card.appendChild(header);

  if (title) {
    const h3 = doc.createElement('h3');
    h3.className = 'lp-run-card__title';
    h3.textContent = title;
    card.appendChild(h3);
  }

  const dl = doc.createElement('dl');
  dl.className = 'lp-run-card__meta';
  appendMetaRow(doc, dl, 'Model:', (lane && lane.model) || 'none');
  appendMetaRow(doc, dl, 'Review:', (lane && lane.review) || 'pending');
  appendMetaRow(doc, dl, 'Updated:', (lane && lane.updated) || 'unknown');
  card.appendChild(dl);

  if (lane && lane.warning) {
    const warn = doc.createElement('p');
    warn.className = 'lp-run-card__warning';
    warn.textContent = lane.warning;
    card.appendChild(warn);
  }

  return card;
}

/**
 * @param {Document|any} doc
 * @param {any} dl
 * @param {string} label
 * @param {string} value
 */
function appendMetaRow(doc, dl, label, value) {
  const row = doc.createElement('div');
  row.className = 'lp-run-card__row';
  const dt = doc.createElement('dt');
  dt.textContent = label;
  const dd = doc.createElement('dd');
  dd.textContent = value;
  row.appendChild(dt);
  row.appendChild(dd);
  dl.appendChild(row);
}

/**
 * Builds the lane strip element (or an empty-state message).
 * @param {Document|any} doc
 * @param {any[]} lanes
 * @returns {any}
 */
export function buildLaneStrip(doc, lanes) {
  if (!Array.isArray(lanes) || lanes.length === 0) {
    const empty = doc.createElement('p');
    empty.className = 'lp-run-view__empty';
    empty.textContent = 'No lanes found in this run tree.';
    return empty;
  }
  const wrap = doc.createElement('div');
  wrap.className = 'lp-run-strip';
  wrap.setAttribute('role', 'list');
  wrap.setAttribute('aria-label', 'Lanes in run');
  for (const lane of lanes) {
    wrap.appendChild(buildLaneCard(doc, lane));
  }
  return wrap;
}

/**
 * Builds the recent-logs element (last 10, newest first) or an empty-state
 * message.
 * @param {Document|any} doc
 * @param {any[]} logs
 * @returns {any}
 */
export function buildLogsSection(doc, logs) {
  if (!Array.isArray(logs) || logs.length === 0) {
    const empty = doc.createElement('p');
    empty.className = 'lp-run-view__empty';
    empty.textContent = 'No log entries found.';
    return empty;
  }

  const wrap = doc.createElement('div');
  wrap.className = 'lp-run-logs';

  const heading = doc.createElement('h3');
  heading.className = 'lp-run-logs__heading';
  heading.textContent = 'Recent logs (last 10)';
  wrap.appendChild(heading);

  const list = doc.createElement('ul');
  list.className = 'lp-run-logs__list';

  const recent = logs.slice(-10).reverse();
  for (const log of recent) {
    const li = doc.createElement('li');
    li.className = 'lp-run-log__item';

    const titleSpan = doc.createElement('span');
    titleSpan.className = 'lp-run-log__title';
    titleSpan.textContent = (log && (log.title || log.file)) || 'untitled';
    li.appendChild(titleSpan);

    if (log && log.laneId) {
      const laneSpan = doc.createElement('span');
      laneSpan.className = 'lp-run-log__lane';
      laneSpan.textContent = log.laneId;
      li.appendChild(laneSpan);
    }

    if (log && log.stamp) {
      const time = doc.createElement('time');
      time.className = 'lp-run-log__stamp';
      time.textContent = log.stamp;
      li.appendChild(time);
    }

    list.appendChild(li);
  }

  wrap.appendChild(list);
  return wrap;
}

/**
 * Builds the board-link element. An <a> is created only when board parses
 * as an https URL; otherwise the raw value (or "Not published") is shown
 * as plain text, never as a clickable link.
 * @param {Document|any} doc
 * @param {string|null} board
 * @returns {any}
 */
export function buildBoardLink(doc, board) {
  const wrap = doc.createElement('p');
  wrap.className = 'lp-run-view__board';

  const label = doc.createElement('span');
  label.textContent = 'Lane board: ';
  wrap.appendChild(label);

  let isHttps = false;
  if (board) {
    try {
      isHttps = new URL(board).protocol === 'https:';
    } catch {
      isHttps = false;
    }
  }

  if (board && isHttps) {
    const link = doc.createElement('a');
    link.href = board;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'lp-run-view__board-link';
    link.textContent = board;
    wrap.appendChild(link);
  } else {
    if (wrap.classList) wrap.classList.add('lp-run-view__board--none');
    const em = doc.createElement('em');
    em.textContent = board ? board : 'Not published';
    wrap.appendChild(em);
  }

  return wrap;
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
 * @param {{ fetchJson?: (url: string) => Promise<any>, defaultRunTreePath?: string|null, autoRefreshIntervalMs?: number }} [deps]
 * @returns {{ unmount: () => void, refresh: (newPath?: string) => Promise<void>, getPath: () => string, setPath: (p: string) => void }}
 */
export function mountRunView(container, deps = {}) {
  if (!container) {
    throw new Error('container element is required');
  }
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) {
    throw new Error('a document is required to mount the run view');
  }

  ensureStyles(doc);

  const fetchJson = deps.fetchJson || defaultFetchJson;
  const autoRefreshIntervalMs = deps.autoRefreshIntervalMs != null ? deps.autoRefreshIntervalMs : 60000;

  let currentPath = deps.defaultRunTreePath != null && String(deps.defaultRunTreePath) !== ''
    ? String(deps.defaultRunTreePath)
    : getDefaultRunTreePath(doc);
  let timerId = null;
  let isDestroyed = false;

  clear(container);
  if (container.classList) container.classList.add('lp-run-view');
  else container.className = `${container.className || ''} lp-run-view`.trim();

  // --- Static shell, built once with createElement (never innerHTML) ---
  const head = doc.createElement('div');
  head.className = 'lp-run-view__head';

  const heading = doc.createElement('h2');
  heading.className = 'lp-run-view__title';
  heading.textContent = 'Run status';
  head.appendChild(heading);

  const form = doc.createElement('form');
  form.className = 'lp-run-view__picker';
  form.setAttribute('role', 'search');
  form.addEventListener('submit', (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
  });

  const label = doc.createElement('label');
  label.setAttribute('for', 'run-tree-path-input');
  label.className = 'lp-run-view__label';
  label.textContent = 'Run tree path';
  form.appendChild(label);

  const input = doc.createElement('input');
  input.type = 'text';
  input.id = 'run-tree-path-input';
  input.className = 'lp-run-view__input';
  input.setAttribute('placeholder', '/path/to/runs/<plan-id>');
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('autocomplete', 'off');
  input.value = currentPath;
  form.appendChild(input);

  const refreshBtn = doc.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.id = 'run-view-refresh-btn';
  refreshBtn.className = 'lp-run-btn lp-run-btn--primary';
  refreshBtn.textContent = 'Refresh';
  form.appendChild(refreshBtn);

  head.appendChild(form);

  const statusEl = doc.createElement('div');
  statusEl.className = 'lp-run-view__error';
  statusEl.setAttribute('role', 'alert');
  statusEl.hidden = true;

  const boardWrap = doc.createElement('div');
  boardWrap.className = 'lp-run-view__board-wrap';

  const lanesWrap = doc.createElement('div');
  lanesWrap.className = 'lp-run-view__lanes-wrap';

  const logsWrap = doc.createElement('div');
  logsWrap.className = 'lp-run-view__logs-wrap';

  container.appendChild(head);
  container.appendChild(statusEl);
  container.appendChild(boardWrap);
  container.appendChild(lanesWrap);
  container.appendChild(logsWrap);

  // --- Dynamic render: rebuilds only the three data sections + status ---
  function render(data, message) {
    if (message) {
      statusEl.textContent = message;
      statusEl.hidden = false;
    } else {
      statusEl.textContent = '';
      statusEl.hidden = true;
    }
    clear(boardWrap);
    boardWrap.appendChild(buildBoardLink(doc, data && data.board));
    clear(lanesWrap);
    lanesWrap.appendChild(buildLaneStrip(doc, data && data.lanes));
    clear(logsWrap);
    logsWrap.appendChild(buildLogsSection(doc, data && data.logs));
  }

  /**
   * Renders the neutral "nothing written yet" state for a run tree path
   * that does not exist yet: no role=alert box (a screen reader must not
   * announce it as an error), just a quiet notice like the empty-lanes /
   * empty-logs messages already use elsewhere in this module.
   * @param {string} path
   */
  function renderEmptyPath(path) {
    statusEl.textContent = '';
    statusEl.hidden = true;
    clear(boardWrap);
    clear(lanesWrap);
    clear(logsWrap);
    const empty = doc.createElement('p');
    empty.className = 'lp-run-view__empty';
    empty.textContent = `No run tree yet at ${path}. Write the plan, or enter another path and press Refresh.`;
    lanesWrap.appendChild(empty);
  }

  /**
   * @param {string} [targetPath]
   * @param {{ isInitialLoad?: boolean }} [opts] isInitialLoad is true only
   *   for the single automatic load mountRunView fires on mount; every
   *   user-initiated call (Refresh button, Enter in the path field) and
   *   every later 60-second auto-refresh tick leaves it false. A 404 on
   *   that first automatic load means the plan simply has not been written
   *   yet, so it renders the neutral empty state instead of an alert
   *   (completion review finding M2, 2026-09-06); a 404 on any later
   *   refresh still means something actually went missing and alerts, same
   *   as it always has.
   */
  async function refresh(targetPath, opts) {
    if (isDestroyed) return;
    const isInitialLoad = !!(opts && opts.isInitialLoad);
    if (typeof targetPath === 'string') {
      currentPath = targetPath;
    } else {
      currentPath = (input.value != null ? String(input.value) : '').trim();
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
      if (isInitialLoad && err && err.status === 404) {
        renderEmptyPath(currentPath);
        return;
      }
      const message = String((err && err.message) || err);
      render(null, `Failed to load run: ${message}`);
    }
  }

  refreshBtn.addEventListener('click', () => {
    refresh();
  });
  input.addEventListener('keydown', (e) => {
    if (e && e.key === 'Enter') {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      refresh();
    }
  });

  // Initial render and load
  if (currentPath) {
    refresh(currentPath, { isInitialLoad: true });
  } else {
    render(null, null);
  }

  // Auto refresh every 60 seconds while visible
  if (autoRefreshIntervalMs > 0 && typeof setInterval !== 'undefined') {
    timerId = setInterval(() => {
      if (doc && doc.hidden) return;
      refresh();
    }, autoRefreshIntervalMs);
  }

  function unmount() {
    isDestroyed = true;
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
    clear(container);
  }

  return {
    unmount,
    refresh,
    getPath: () => currentPath,
    setPath: (p) => {
      currentPath = String(p || '');
      input.value = currentPath;
    },
  };
}
