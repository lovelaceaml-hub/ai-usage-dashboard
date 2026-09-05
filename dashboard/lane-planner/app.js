// @ts-check
/**
 * Lane Planner page: lay out critic/writer/researcher lanes on model cards,
 * see rule warnings live, preview the generated plan markdown and kickoff
 * prompt, and write the plan file through the fenced Write API.
 *
 * Vanilla ES module, no build step, no dependency. Builds against Lane 1's
 * settled interfaces (./catalog.js, ./rules.js, ./generator.js) by name only;
 * it does not assume anything about their internals beyond what the work
 * order's Settled interfaces section states.
 *
 * Until Lane 3's server routes exist, this page can be verified standalone
 * with the ?mock=1 query flag, which routes every /api/... call to an
 * in-page mock (see mockFetch()). Without that flag every call is real: a
 * failure shows a visible error in the page and never fabricates success.
 */
import { MODELS, DEFAULTS, PRESETS } from './catalog.js';
import { checkLayout, poolStateFor } from './rules.js';
import * as generatorMod from './generator.js';

// ---------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'plan';
}

function todayStamp() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const child of children || []) {
    if (child === null || child === undefined) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function announce(message) {
  const region = document.getElementById('warnings-live-region');
  if (region) region.textContent = message;
}

/** Shows a visible, non-dismissed-by-itself error banner in the page. Used
 * for every real (non-mock) API failure: the mock never fabricates success,
 * and outside ?mock=1 there is no fallback data, so a failed call must be
 * visible rather than silently ignored. */
function showApiError(message) {
  const banner = document.getElementById('api-error-banner');
  if (banner) {
    banner.textContent = message;
    banner.removeAttribute('hidden');
  }
  announce(message);
}
function clearApiError() {
  const banner = document.getElementById('api-error-banner');
  if (banner) banner.setAttribute('hidden', '');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

// ---------------------------------------------------------------------
// In-page mock (interface contract stand-in until Lane 3 lands)
// ---------------------------------------------------------------------

function mockStatus() {
  const iso = (mins) => new Date(Date.now() + mins * 60000).toISOString();
  return {
    providers: {
      claude: {
        windows: [
          { key: 'seven_day', percent: 42, resetsAt: iso(60 * 24 * 3) },
          { key: 'five_hour', percent: 12, resetsAt: iso(90) },
          // seven_day_fable is intentionally absent so Fable reads "unknown".
        ],
      },
      codex: {
        windows: [
          { key: 'primary', percent: 100, resetsAt: iso(60 * 20) },
          { key: 'spark', percent: 8, resetsAt: iso(60 * 4) },
          { key: 'spark_weekly', percent: 8, resetsAt: iso(60 * 24 * 6) },
        ],
      },
      antigravity: {
        windows: [
          { key: 'gemini_bucket', percent: 31, resetsAt: iso(60 * 5) },
          { key: 'gemini_weekly_bucket', percent: 20, resetsAt: iso(60 * 24 * 4) },
        ],
      },
    },
  };
}

function mockTargets() {
  // Real shape: GET /api/lane-planner/targets -> { dirs: [...] }.
  return {
    dirs: [
      '/Users/anthony/Projects/docs',
      '/Users/anthony/Projects/ai-usage-dashboard/docs',
    ],
  };
}

function mockPlans(dir) {
  // Real shape: GET /api/lane-planner/plans?dir=<abs> ->
  // { plans: [{ path, title, lanes: [{ id, title }] }] }.
  return {
    plans: [
      {
        path: `${dir}/PLAN-lane-planner.md`,
        title: 'Lane Planner',
        lanes: [
          { id: 'L0', title: 'Attack this plan' },
          { id: 'L1', title: 'Rules and generator' },
          { id: 'L2', title: 'The page' },
          { id: 'L3', title: 'The write API' },
        ],
      },
      {
        path: `${dir}/PLAN-speed-first-parallel.md`,
        title: 'Speed first, parallel by default',
        lanes: [{ id: 'L0', title: 'Attack this plan' }],
      },
    ],
  };
}

function sha256Like(text) {
  // Not a real digest (no crypto dependency needed for the mock); stable
  // enough for the mock's own confirm/mismatch round trip.
  let h = 0;
  for (let i = 0; i < text.length; i += 1) {
    h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  }
  return `mock-${(h >>> 0).toString(16)}`;
}

/** Layout-name rule from the settled API routes section, shared by the
 * client-side check (before ever sending a request) and the mock's own
 * validation (mirroring the real server, which enforces this too). */
const LAYOUT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LAYOUT_NAME_HELP = 'Layout names must start with a lowercase letter or digit, contain only lowercase letters, digits, and hyphens, and be at most 40 characters.';

function mockPreview(apiLayout) {
  const layout = apiLayout;
  let text = '';
  try {
    text = generatorMod.renderNewPlan(layout);
  } catch {
    text = `# ${layout.title || 'Untitled plan'}\n`;
  }
  const runTreePath = `${layout.targetDocsDir}/runs/${layout.planId}`;
  const runTreeCommand = `bash /Users/anthony/.claude/scripts/new-run-tree.sh ${layout.targetDocsDir} ${layout.planId} `
    + (layout.mode === 'update' && layout.existingPlanPath ? layout.existingPlanPath : `${layout.targetDocsDir}/PLAN-${layout.planId}.md`);
  if (layout.mode === 'update') {
    const targetPath = layout.existingPlanPath || `${layout.targetDocsDir}/PLAN-${layout.planId}.md`;
    const diffLines = [
      `--- a${targetPath}`,
      `+++ b${targetPath}`,
      '@@ mock diff: full regeneration not shown by the mock @@',
      ...text.split('\n').slice(0, 12).map((l) => `+${l}`),
    ];
    return {
      targetPath,
      exists: true,
      sha256: sha256Like(text),
      text,
      diff: diffLines.join('\n'),
      report: {
        updated: (layout.lanes || []).filter((l) => l.role !== 'integration').map((l) => l.id),
        appended: [],
        flaggedMissing: [],
        titleDiffers: [],
      },
      runTreeCommand,
      runTreePath,
    };
  }
  // New-plan mode targets a file that does not exist yet: no prior content
  // to hash or diff against, so sha256, diff, and report are all null.
  const targetPath = `${layout.targetDocsDir}/PLAN-${layout.planId}.md`;
  return {
    targetPath,
    exists: false,
    sha256: null,
    text,
    diff: null,
    report: null,
    runTreeCommand,
    runTreePath,
  };
}

function mockWrite(apiLayout, confirm, sha256) {
  const layout = apiLayout;
  const planPath = layout.mode === 'update' && layout.existingPlanPath
    ? layout.existingPlanPath
    : `${layout.targetDocsDir}/PLAN-${layout.planId}.md`;
  const runTreePath = `${layout.targetDocsDir}/runs/${layout.planId}`;
  return {
    planPath,
    runTreePath,
    scriptExitCode: 0,
    scriptOutput: `(mock) new-run-tree.sh ${layout.targetDocsDir} ${layout.planId} ${planPath}\ncreated ${runTreePath}/`,
    scriptWarnings: layout.mode === 'update' ? ['INDEX.md was not updated, update it by hand'] : [],
    written: [planPath],
  };
}

const savedLayoutsMock = new Map(); // name -> { layout, savedAt }

async function mockFetch(path, opts) {
  const method = (opts && opts.method) || 'GET';
  const url = new URL(path, window.location.origin);
  const body = opts && opts.body ? JSON.parse(opts.body) : null;

  if (url.pathname === '/api/status' && method === 'GET') {
    return { ok: true, status: 200, json: mockStatus() };
  }
  if (url.pathname === '/api/lane-planner/targets' && method === 'GET') {
    return { ok: true, status: 200, json: mockTargets() };
  }
  if (url.pathname === '/api/lane-planner/plans' && method === 'GET') {
    return { ok: true, status: 200, json: mockPlans(url.searchParams.get('dir') || '/Users/anthony/Projects/docs') };
  }
  if (url.pathname === '/api/lane-planner/preview' && method === 'POST') {
    return { ok: true, status: 200, json: mockPreview(body.layout) };
  }
  if (url.pathname === '/api/lane-planner/write' && method === 'POST') {
    return { ok: true, status: 200, json: mockWrite(body.layout, body.confirm, body.sha256) };
  }
  if (url.pathname === '/api/lane-planner/layouts' && method === 'GET') {
    return {
      ok: true,
      status: 200,
      json: { layouts: Array.from(savedLayoutsMock.entries()).map(([name, rec]) => ({ name, savedAt: rec.savedAt })) },
    };
  }
  const layoutNameMatch = url.pathname.match(/^\/api\/lane-planner\/layouts\/([^/]+)$/);
  if (layoutNameMatch) {
    const name = decodeURIComponent(layoutNameMatch[1]);
    if (method === 'GET') {
      const rec = savedLayoutsMock.get(name);
      if (!rec) return { ok: false, status: 404, json: { error: `no saved layout named "${name}"` } };
      return { ok: true, status: 200, json: rec.layout };
    }
    if (method === 'PUT') {
      if (!LAYOUT_NAME_RE.test(name)) {
        return { ok: false, status: 400, json: { error: LAYOUT_NAME_HELP } };
      }
      savedLayoutsMock.set(name, { layout: body, savedAt: new Date().toISOString() });
      return { ok: true, status: 200, json: { ok: true } };
    }
    if (method === 'DELETE') {
      savedLayoutsMock.delete(name);
      return { ok: true, status: 200, json: { ok: true } };
    }
  }
  return { ok: false, status: 404, json: { error: `no route for ${method} ${url.pathname}` } };
}

// The mock is opt-in only, behind ?mock=1. It never activates on a 404 or
// any other real response status: an unflagged page that gets an API
// failure shows a visible error, never fabricated success.
const MOCK_ENABLED = new URLSearchParams(window.location.search).get('mock') === '1';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE']);

/** Fetch a JSON API. Real requests only, unless ?mock=1 is present, in which
 * case every /api/lane-planner/... and /api/status call goes to the in-page
 * mock instead (see MOCK_ENABLED above). Every mutating request (POST/PUT/
 * DELETE) carries Content-Type: application/json and X-Lane-Planner: 1,
 * which the server requires (403 without them). */
async function apiFetch(path, opts) {
  const method = (opts && opts.method) || 'GET';
  const finalOpts = { ...(opts || {}) };
  if (MUTATING_METHODS.has(method)) {
    finalOpts.headers = {
      'content-type': 'application/json',
      'x-lane-planner': '1',
      ...(opts && opts.headers ? opts.headers : {}),
    };
  }
  if (MOCK_ENABLED) {
    return mockFetch(path, finalOpts);
  }
  try {
    const res = await fetch(path, finalOpts);
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json, networkError: false };
  } catch {
    return { ok: false, status: 0, json: null, networkError: true };
  }
}

// ---------------------------------------------------------------------
// State
// ---------------------------------------------------------------------

let nextSlotSeq = 0;
function makeSlot(role) {
  nextSlotSeq += 1;
  return { uid: `slot-${role}-${nextSlotSeq}`, role, assigned: null };
}

function coordinatorModels() {
  return MODELS.filter((m) => m.coordinatorOnly);
}
function nonCoordinatorModels() {
  return MODELS.filter((m) => !m.coordinatorOnly);
}
function modelById(id) {
  return MODELS.find((m) => m.id === id) || null;
}
function defaultEffortFor(model) {
  if (!model) return 'high';
  return model.efforts.includes('high') ? 'high' : model.efforts[0];
}

const defaultCoordinator = coordinatorModels()[0] || { id: 'fable-5-1', efforts: ['high'] };

const state = {
  title: 'Lane Planner',
  planId: `${todayStamp()}-lane-planner`,
  planIdEdited: false,
  targetDocsDir: '/Users/anthony/Projects/docs',
  mode: 'new',
  existingPlanPath: null,
  runner: 'coordinator',
  coordinatorModelId: defaultCoordinator.id,
  slots: {
    critic: [makeSlot('critic')],
    writer: [makeSlot('writer')],
    researcher: [],
  },
  integration: {
    completionReviewer: { modelId: DEFAULTS.completionReviewer.modelId, effort: DEFAULTS.completionReviewer.effort },
    hygiene: DEFAULTS.hygiene,
  },
  overrides: [],
  status: null,
  selectedCardId: null,
  selectedSlotUid: null,
  dragCardId: null,
  writeDialog: {
    previewSha256: null,
    previewText: '',
  },
};

// slotUid -> DOM element registry so drop/keyboard handlers can find each other
const slotRegistry = new Map();

// ---------------------------------------------------------------------
// Layout assembly (matches the Layout JSON schema v1 from the settled
// interfaces section)
// ---------------------------------------------------------------------

function buildLayout() {
  const lanes = [];
  let idCounter = 0;
  const nextId = () => {
    const id = `L${idCounter}`;
    idCounter += 1;
    return id;
  };

  for (const slot of state.slots.critic) {
    if (!slot.assigned) continue;
    lanes.push({
      id: nextId(),
      role: 'critic',
      title: slot.assigned.title || 'Attack this plan',
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      readOnly: true,
      dependsOn: [],
      _slotUid: slot.uid,
    });
  }
  for (const slot of state.slots.writer) {
    if (!slot.assigned) continue;
    lanes.push({
      id: nextId(),
      role: 'writer',
      title: slot.assigned.title || '',
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      ownedPaths: (slot.assigned.ownedPaths || '').split('\n').map((s) => s.trim()).filter(Boolean),
      reviewer: slot.assigned.reviewer ? { modelId: slot.assigned.reviewer.modelId, effort: slot.assigned.reviewer.effort } : null,
      dependsOn: [],
      _slotUid: slot.uid,
    });
  }
  for (const slot of state.slots.researcher) {
    if (!slot.assigned) continue;
    lanes.push({
      id: nextId(),
      role: 'researcher',
      title: slot.assigned.title || '',
      modelId: slot.assigned.modelId,
      effort: slot.assigned.effort,
      readOnly: true,
      dependsOn: [],
      _slotUid: slot.uid,
    });
  }

  const integrationId = nextId();
  const dependsOn = lanes.map((l) => l.id);
  lanes.push({
    id: integrationId,
    role: 'integration',
    title: 'Integration',
    modelId: state.coordinatorModelId,
    completionReviewer: { modelId: state.integration.completionReviewer.modelId, effort: state.integration.completionReviewer.effort },
    hygiene: state.integration.hygiene,
    dependsOn,
    _slotUid: 'integration',
  });

  return {
    schemaVersion: 1,
    title: state.title,
    planId: state.planId,
    targetDocsDir: state.targetDocsDir,
    mode: state.mode,
    existingPlanPath: state.existingPlanPath,
    runner: state.runner,
    coordinator: { modelId: state.coordinatorModelId },
    lanes,
    overrides: state.overrides,
  };
}

/** Strips this app's own bookkeeping (_slotUid, used only to map a warning
 * or a click back to the slot that produced it) before a layout crosses the
 * wire to generator.js or the Write API. The wire format is exactly the
 * Layout JSON schema (version 1) from the plan's Settled interfaces section:
 * schemaVersion, title, planId, targetDocsDir, mode, existingPlanPath,
 * runner, coordinator, lanes, overrides. Nothing else. */
function toApiLayout(layout) {
  return {
    ...layout,
    lanes: layout.lanes.map(({ _slotUid, ...rest }) => rest),
  };
}

// ---------------------------------------------------------------------
// Warnings
// ---------------------------------------------------------------------

function isOverridden(slotId, code) {
  return state.overrides.some((o) => o.slotId === slotId && o.code === code);
}

function keepWarning(slotId, code, message) {
  if (isOverridden(slotId, code)) return;
  state.overrides.push({ slotId, code, message, keptAt: new Date().toISOString() });
  announce(`Warning kept: ${message}`);
  renderAll();
}

function warningsForSlot(warnings, slotId) {
  return warnings.filter((w) => w.slotId === slotId);
}

function renderWarningBadges(container, warnings, slotId) {
  const mine = warningsForSlot(warnings, slotId);
  for (const w of mine) {
    const kept = isOverridden(slotId, w.code);
    const badge = el('div', { class: `lp-warning${kept ? ' lp-warning--kept' : ''}`, role: 'note' }, [
      el('span', { text: w.message }),
    ]);
    if (!kept) {
      badge.appendChild(el('button', {
        type: 'button',
        text: 'Keep anyway',
        onclick: () => keepWarning(slotId, w.code, w.message),
      }));
    } else {
      badge.appendChild(el('span', { text: '(kept)' }));
    }
    container.appendChild(badge);
  }
}

// ---------------------------------------------------------------------
// Pool badge rendering
// ---------------------------------------------------------------------

function poolBadgeInfo(modelId) {
  let state_ = { percent: null, resetsAt: null, unknown: true, reason: '' };
  try {
    state_ = poolStateFor(modelId, state.status);
  } catch {
    state_ = { percent: null, resetsAt: null, unknown: true, reason: 'rules module error' };
  }
  if (state_.unknown || state_.percent === null || state_.percent === undefined) {
    return { text: 'unknown', level: 'unknown' };
  }
  const pct = Math.round(state_.percent);
  let level = 'ok';
  if (pct >= 100) level = 'full';
  else if (pct >= 80) level = 'high';
  return { text: `${pct}%`, level };
}

// ---------------------------------------------------------------------
// Drag / drop / tap-to-assign wiring
// ---------------------------------------------------------------------

function clearSelection() {
  state.selectedCardId = null;
  state.selectedSlotUid = null;
  document.querySelectorAll('[aria-pressed="true"].lp-card').forEach((c) => c.setAttribute('aria-pressed', 'false'));
  document.querySelectorAll('.lp-slot[data-selected="true"]').forEach((s) => s.setAttribute('data-selected', 'false'));
}

function selectCard(modelId) {
  if (state.selectedSlotUid) {
    assignToSlot(state.selectedSlotUid, modelId);
    clearSelection();
    renderAll();
    return;
  }
  state.selectedCardId = state.selectedCardId === modelId ? null : modelId;
  renderTray();
}

function selectSlot(uid) {
  if (state.selectedCardId) {
    assignToSlot(uid, state.selectedCardId);
    clearSelection();
    renderAll();
    return;
  }
  state.selectedSlotUid = state.selectedSlotUid === uid ? null : uid;
  renderAll();
}

function findSlot(uid) {
  for (const role of ['critic', 'writer', 'researcher']) {
    const found = state.slots[role].find((s) => s.uid === uid);
    if (found) return { slot: found, role };
  }
  return null;
}

function assignToSlot(uid, modelId) {
  if (uid === 'integration-reviewer') {
    state.integration.completionReviewer.modelId = modelId;
    state.integration.completionReviewer.effort = defaultEffortFor(modelById(modelId));
    announce(`Completion reviewer set to ${modelById(modelId)?.label || modelId}`);
    return;
  }
  const reviewerMatch = /^(.+):reviewer$/.exec(uid);
  if (reviewerMatch) {
    const found = findSlot(reviewerMatch[1]);
    if (found && found.slot.assigned) {
      found.slot.assigned.reviewer = { modelId, effort: defaultEffortFor(modelById(modelId)) };
      announce(`Reviewer set to ${modelById(modelId)?.label || modelId}`);
    }
    return;
  }
  const found = findSlot(uid);
  if (!found) return;
  const model = modelById(modelId);
  found.slot.assigned = {
    modelId,
    title: found.slot.assigned?.title || '',
    effort: defaultEffortFor(model),
    ownedPaths: found.slot.assigned?.ownedPaths || '',
    reviewer: found.role === 'writer' ? { modelId: DEFAULTS.reviewer.modelId, effort: DEFAULTS.reviewer.effort } : undefined,
  };
  announce(`${model ? model.label : modelId} assigned to a ${found.role} slot`);
}

// ---------------------------------------------------------------------
// Rendering: model tray
// ---------------------------------------------------------------------

function renderTray() {
  const tray = document.getElementById('model-tray');
  if (!tray) return;
  tray.innerHTML = '';
  for (const model of MODELS) {
    const badge = poolBadgeInfo(model.id);
    const pressed = state.selectedCardId === model.id;
    const card = el('div', {
      class: 'lp-card',
      role: 'option',
      tabindex: '0',
      draggable: 'true',
      'aria-pressed': pressed ? 'true' : 'false',
      'aria-label': `${model.label}, pool ${badge.text}${model.coordinatorOnly ? ', coordinator only' : ''}`,
      ondragstart: (ev) => {
        state.dragCardId = model.id;
        ev.dataTransfer.setData('text/plain', model.id);
        ev.dataTransfer.effectAllowed = 'copy';
        card.setAttribute('data-dragging', 'true');
      },
      ondragend: () => {
        card.removeAttribute('data-dragging');
        state.dragCardId = null;
      },
      onclick: () => selectCard(model.id),
      onkeydown: (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectCard(model.id);
        } else if (ev.key === 'Escape') {
          clearSelection();
          renderAll();
        }
      },
      onpointerdown: (ev) => {
        if (ev.pointerType !== 'touch') return;
        startTouchDrag(ev, model.id);
      },
    }, [
      el('div', { class: 'lp-card__label', text: model.label }),
      el('div', { class: 'lp-card__meta', text: `${model.runtime}${model.coordinatorOnly ? ', coordinator only' : ''}` }),
      el('div', { class: 'lp-card__pool', 'data-level': badge.level, text: badge.text }),
    ]);
    tray.appendChild(card);
  }
}

// Touch drag fallback: HTML5 dragstart/drop does not fire reliably on touch
// browsers, so pointer events drive a floating ghost and we resolve the drop
// target with elementFromPoint on pointerup.
let touchGhost = null;
function startTouchDrag(ev, modelId) {
  ev.preventDefault();
  const model = modelById(modelId);
  touchGhost = el('div', { class: 'lp-card', style: 'position:fixed;z-index:999;pointer-events:none;opacity:0.85;width:150px;' }, [
    el('div', { class: 'lp-card__label', text: model ? model.label : modelId }),
  ]);
  document.body.appendChild(touchGhost);
  moveGhost(ev.clientX, ev.clientY);

  function moveGhost(x, y) {
    touchGhost.style.left = `${x - 60}px`;
    touchGhost.style.top = `${y - 20}px`;
  }
  function onMove(e) {
    moveGhost(e.clientX, e.clientY);
  }
  function onUp(e) {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    if (touchGhost) {
      touchGhost.remove();
      touchGhost = null;
    }
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const slotEl = target && target.closest ? target.closest('[data-slot-uid]') : null;
    if (slotEl) {
      assignToSlot(slotEl.getAttribute('data-slot-uid'), modelId);
      renderAll();
    }
  }
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp, { once: true });
}

// ---------------------------------------------------------------------
// Rendering: a single slot (shared by writer/critic/researcher and the
// nested reviewer / completion-reviewer sub-slots)
// ---------------------------------------------------------------------

function wireDropTarget(node, uid) {
  node.setAttribute('data-slot-uid', uid);
  node.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = 'copy';
    node.setAttribute('data-dragover', 'true');
  });
  node.addEventListener('dragleave', () => node.removeAttribute('data-dragover'));
  node.addEventListener('drop', (ev) => {
    ev.preventDefault();
    // A reviewer / completion-reviewer drop zone nests inside its lane's own
    // drop zone; stop here so one drop does not also assign the outer lane.
    ev.stopPropagation();
    node.removeAttribute('data-dragover');
    const modelId = ev.dataTransfer.getData('text/plain') || state.dragCardId;
    if (modelId) {
      assignToSlot(uid, modelId);
      renderAll();
    }
  });
}

function renderReviewerBlock(parent, uid, current, labelText, warnings, slotIdForWarnings) {
  const wrap = el('div', { class: 'lp-slot__reviewer' }, [
    el('div', { class: 'lp-slot__reviewer-title', text: labelText }),
  ]);
  const isSelected = state.selectedSlotUid === uid;
  const inner = el('div', {
    class: 'lp-slot',
    'data-filled': current ? 'true' : 'false',
    'data-empty': current ? 'false' : 'true',
    'data-selected': isSelected ? 'true' : 'false',
    tabindex: '0',
    role: 'button',
    'aria-label': current ? `${labelText}: ${modelById(current.modelId)?.label || current.modelId}, press Enter to reassign` : `Empty ${labelText.toLowerCase()} drop zone, press Enter to select then choose a card`,
    // This slot nests inside a writer/integration slot that has its own
    // click handler; stop propagation so a tap here does not also re-select
    // the outer lane slot underneath it.
    onclick: (ev) => { ev.stopPropagation(); selectSlot(uid); },
    onkeydown: (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        selectSlot(uid);
      } else if (ev.key === 'Escape') {
        ev.stopPropagation();
        clearSelection();
        renderAll();
      }
    },
  }, []);
  wireDropTarget(inner, uid);
  if (current) {
    const model = modelById(current.modelId);
    inner.appendChild(el('div', { class: 'lp-slot__model', text: model ? model.label : current.modelId }));
    const effortSelect = el('select', {
      'aria-label': `${labelText} effort`,
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => { current.effort = ev.target.value; renderAll(); },
    }, (model ? model.efforts : ['high']).map((eff) => el('option', { value: eff, selected: eff === current.effort ? true : undefined, text: eff })));
    inner.appendChild(effortSelect);
  } else {
    inner.appendChild(el('span', { text: 'Drop a card here' }));
  }
  wrap.appendChild(inner);
  if (slotIdForWarnings !== null) renderWarningBadges(wrap, warnings, slotIdForWarnings);
  parent.appendChild(wrap);
}

function renderSlot(slot, role, warnings, laneId) {
  const isSelected = state.selectedSlotUid === slot.uid;
  const container = el('div', {
    class: 'lp-slot',
    'data-empty': slot.assigned ? 'false' : 'true',
    'data-filled': slot.assigned ? 'true' : 'false',
    'data-selected': isSelected ? 'true' : 'false',
    tabindex: '0',
    role: 'button',
    'aria-label': slot.assigned
      ? `${role} slot, ${modelById(slot.assigned.modelId)?.label || slot.assigned.modelId}, press Enter to select`
      : `Empty ${role} slot, press Enter to select then choose a card, or drop a card here`,
    onclick: (ev) => {
      // Defense in depth: the nested reviewer sub-slot stops its own click
      // from bubbling here, but also ignore anything that lands inside it
      // (or a form control) so a tap there never re-targets this outer slot.
      if (ev.target.closest('button, select, input, textarea, .lp-slot__reviewer')) return;
      selectSlot(slot.uid);
    },
    onkeydown: (ev) => {
      if (ev.target !== container) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectSlot(slot.uid);
      } else if (ev.key === 'Escape') {
        clearSelection();
        renderAll();
      }
    },
  }, []);
  wireDropTarget(container, slot.uid);

  if (!slot.assigned) {
    container.appendChild(el('span', { text: `Empty ${role} slot` }));
    slotRegistry.set(slot.uid, container);
    return container;
  }

  const model = modelById(slot.assigned.modelId);
  const head = el('div', { class: 'lp-slot__head' }, [
    el('span', { class: 'lp-slot__model', text: model ? model.label : slot.assigned.modelId }),
    el('button', {
      type: 'button',
      class: 'lp-slot__remove',
      'aria-label': `Remove model from this ${role} slot`,
      onclick: (ev) => { ev.stopPropagation(); slot.assigned = null; renderAll(); },
      text: '×',
    }),
  ]);
  container.appendChild(head);

  if (role === 'writer' || role === 'researcher') {
    const titleField = el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Lane title' }),
      el('input', {
        type: 'text',
        value: slot.assigned.title || '',
        placeholder: role === 'writer' ? 'e.g. The page' : 'e.g. Research spike',
        onclick: (ev) => ev.stopPropagation(),
        oninput: (ev) => { slot.assigned.title = ev.target.value; renderPreview(); },
      }),
    ]);
    container.appendChild(titleField);
  }

  if (role === 'writer') {
    const pathsField = el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Owned paths (one per line)' }),
      el('textarea', {
        onclick: (ev) => ev.stopPropagation(),
        oninput: (ev) => { slot.assigned.ownedPaths = ev.target.value; renderPreview(); },
        text: slot.assigned.ownedPaths || '',
      }),
    ]);
    container.appendChild(pathsField);
  }

  const effortField = el('div', { class: 'lp-slot__field' }, [
    el('label', { text: 'Effort' }),
    el('select', {
      onclick: (ev) => ev.stopPropagation(),
      onchange: (ev) => { slot.assigned.effort = ev.target.value; renderAll(); },
    }, (model ? model.efforts : ['high']).map((eff) => el('option', { value: eff, selected: eff === slot.assigned.effort ? true : undefined, text: eff }))),
  ]);
  container.appendChild(effortField);

  if (laneId !== null) renderWarningBadges(container, warnings, laneId);

  if (role === 'writer') {
    // The lane-level warnings for this writer (pool-full, writer-grades-self,
    // etc.) already rendered above via renderWarningBadges(container, ...);
    // pass no warnings here so they are not duplicated inside the nested
    // reviewer box.
    renderReviewerBlock(container, `${slot.uid}:reviewer`, slot.assigned.reviewer, 'Reviewer', [], null);
  }

  slotRegistry.set(slot.uid, container);
  return container;
}

// ---------------------------------------------------------------------
// Rendering: board (columns + integration)
// ---------------------------------------------------------------------

function laneIdForSlot(layout, slotUid) {
  const lane = layout.lanes.find((l) => l._slotUid === slotUid);
  return lane ? lane.id : null;
}

function renderColumn(roleKey, roleLabel, layout, warnings) {
  const list = state.slots[roleKey];
  const column = el('div', { class: 'lp-column' }, [
    el('div', { class: 'lp-column__head' }, [
      el('h2', { class: 'lp-column__title', text: roleLabel }),
      el('div', { class: 'lp-column__stepper' }, [
        el('button', {
          type: 'button',
          'aria-label': `Remove a ${roleLabel} slot`,
          onclick: () => { list.pop(); renderAll(); },
          text: '−',
        }),
        el('span', { class: 'lp-column__count', text: String(list.length) }),
        el('button', {
          type: 'button',
          'aria-label': `Add a ${roleLabel} slot`,
          onclick: () => { list.push(makeSlot(roleKey)); renderAll(); },
          text: '+',
        }),
      ]),
    ]),
  ]);
  for (const slot of list) {
    const laneId = slot.assigned ? laneIdForSlot(layout, slot.uid) : null;
    column.appendChild(renderSlot(slot, roleKey, warnings, laneId));
  }
  if (roleKey === 'critic') {
    renderWarningBadges(column, warnings, null); // missing-critic has no slotId
  }
  return column;
}

function renderIntegrationColumn(layout, warnings) {
  const integrationLane = layout.lanes[layout.lanes.length - 1];
  const coordModel = modelById(state.coordinatorModelId);
  const box = el('div', { class: 'lp-integration' }, [
    el('h2', { class: 'lp-integration__title', text: 'Integration' }),
    el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Runner' }),
      el('select', {
        'aria-label': 'Runner',
        onchange: (ev) => { state.runner = ev.target.value; renderAll(); },
      }, ['coordinator', 'fresh-chats'].map((r) => el('option', { value: r, selected: r === state.runner ? true : undefined, text: r }))),
    ]),
    el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Coordinator model' }),
      el('select', {
        'aria-label': 'Coordinator model',
        onchange: (ev) => { state.coordinatorModelId = ev.target.value; renderAll(); },
      }, coordinatorModels().map((m) => el('option', { value: m.id, selected: m.id === state.coordinatorModelId ? true : undefined, text: m.label }))),
    ]),
    el('div', { class: 'lp-slot__field' }, [
      el('label', { text: 'Model (fixed to coordinator)' }),
      el('span', { class: 'lp-slot__model', text: coordModel ? coordModel.label : state.coordinatorModelId }),
    ]),
  ]);
  renderWarningBadges(box, warnings, integrationLane.id);
  renderReviewerBlock(box, 'integration-reviewer', state.integration.completionReviewer, 'Completion reviewer', [], null);
  box.appendChild(el('div', { class: 'lp-slot__field' }, [
    el('label', { text: 'Hygiene sweep' }),
    el('input', {
      type: 'text',
      value: state.integration.hygiene,
      onchange: (ev) => { state.integration.hygiene = ev.target.value; renderPreview(); },
    }),
  ]));
  return box;
}

function renderBoard() {
  const layout = buildLayout();
  let warnings = [];
  try {
    warnings = checkLayout(layout, state.status) || [];
  } catch {
    warnings = [];
  }

  const board = document.getElementById('lane-board');
  if (!board) return layout;
  board.innerHTML = '';
  board.appendChild(renderColumn('critic', 'Critics', layout, warnings));
  board.appendChild(renderColumn('writer', 'Writers', layout, warnings));
  board.appendChild(renderColumn('researcher', 'Researchers', layout, warnings));
  board.appendChild(renderIntegrationColumn(layout, warnings));

  const total = warnings.filter((w) => !isOverridden(w.slotId, w.code)).length;
  if (total > 0) announce(`${total} warning${total === 1 ? '' : 's'} in the current layout`);
  return layout;
}

/** Absolute path this layout's plan file would live at (mode "new") or does
 * live at (mode "update", where it is just existingPlanPath). Matches the
 * exact convention Lane 1's generator and Lane 3's API both use. */
function planPathFor(layout) {
  return layout.mode === 'update' && layout.existingPlanPath
    ? layout.existingPlanPath
    : `${layout.targetDocsDir}/PLAN-${layout.planId}.md`;
}

/** Absolute path of this plan's record tree. Same convention as planPathFor. */
function runTreePathFor(layout) {
  return `${layout.targetDocsDir}/runs/${layout.planId}`;
}

function renderPreview() {
  const layout = buildLayout();
  const apiLayout = toApiLayout(layout);
  const planPre = document.getElementById('plan-preview');
  const kickoffPre = document.getElementById('kickoff-preview');
  if (planPre) {
    try {
      planPre.textContent = generatorMod.renderNewPlan(apiLayout);
    } catch (err) {
      planPre.textContent = `(preview unavailable: ${err && err.message ? err.message : 'generator error'})`;
    }
  }
  if (kickoffPre) {
    try {
      kickoffPre.textContent = generatorMod.renderKickoff(apiLayout, planPathFor(layout), runTreePathFor(layout));
    } catch (err) {
      kickoffPre.textContent = `(kickoff unavailable: ${err && err.message ? err.message : 'generator error'})`;
    }
  }
}

function renderAll() {
  renderTray();
  const layout = renderBoard();
  renderPreview();
  return layout;
}

// ---------------------------------------------------------------------
// Status polling
// ---------------------------------------------------------------------

async function pollStatus() {
  const res = await apiFetch('/api/status');
  if (res.ok && res.json) {
    state.status = res.json;
    clearApiError();
    renderAll();
  } else if (!MOCK_ENABLED) {
    // No fabricated pool data: cards keep showing "unknown" (see
    // poolBadgeInfo, which already treats a missing state.status as
    // unknown), and the failure is surfaced rather than hidden.
    showApiError('Could not load pool status from /api/status. Pool badges show "unknown" until this succeeds.');
  }
}

// ---------------------------------------------------------------------
// Theme toggle (mirrors the main dashboard's app.js pattern)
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
    });
  });
}

// ---------------------------------------------------------------------
// Layouts menu (save / load / delete / preset), backed by Lane 3's API
// ---------------------------------------------------------------------

function loadPreset(preset) {
  state.slots = { critic: [], writer: [], researcher: [] };
  for (const laneSpec of preset.lanes) {
    const slot = makeSlot(laneSpec.role);
    if (laneSpec.modelId) {
      slot.assigned = {
        modelId: laneSpec.modelId,
        title: laneSpec.title || '',
        effort: laneSpec.effort || defaultEffortFor(modelById(laneSpec.modelId)),
        ownedPaths: '',
        reviewer: laneSpec.role === 'writer' ? { modelId: DEFAULTS.reviewer.modelId, effort: DEFAULTS.reviewer.effort } : undefined,
      };
    }
    state.slots[laneSpec.role].push(slot);
  }
  if (preset.integration && preset.integration.completionReviewer) {
    state.integration.completionReviewer = { ...preset.integration.completionReviewer };
  }
  renderAll();
}

function applySavedLayout(layout) {
  state.title = layout.title || state.title;
  state.planId = layout.planId || state.planId;
  state.targetDocsDir = layout.targetDocsDir || state.targetDocsDir;
  state.runner = layout.runner || state.runner;
  state.coordinatorModelId = (layout.coordinator && layout.coordinator.modelId) || state.coordinatorModelId;
  state.overrides = layout.overrides || [];
  state.slots = { critic: [], writer: [], researcher: [] };
  for (const lane of layout.lanes || []) {
    if (lane.role === 'integration') {
      if (lane.completionReviewer) state.integration.completionReviewer = { ...lane.completionReviewer };
      if (lane.hygiene) state.integration.hygiene = lane.hygiene;
      continue;
    }
    const slot = makeSlot(lane.role);
    slot.assigned = {
      modelId: lane.modelId,
      title: lane.title || '',
      effort: lane.effort || 'high',
      ownedPaths: Array.isArray(lane.ownedPaths) ? lane.ownedPaths.join('\n') : '',
      reviewer: lane.reviewer ? { modelId: lane.reviewer.modelId, effort: lane.reviewer.effort } : undefined,
    };
    state.slots[lane.role].push(slot);
  }
  renderAll();
}

async function toggleLayoutsMenu(forceOpen) {
  const panel = document.getElementById('layouts-menu-panel');
  const btn = document.getElementById('layouts-menu-btn');
  if (!panel || !btn) return;
  const open = forceOpen !== undefined ? forceOpen : panel.hasAttribute('hidden');
  if (!open) {
    panel.setAttribute('hidden', '');
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  panel.removeAttribute('hidden');
  btn.setAttribute('aria-expanded', 'true');
  panel.innerHTML = 'Loading...';
  const rows = [];
  rows.push(el('div', { class: 'lp-layouts-menu__row' }, [
    el('span', { text: 'Last run shape (preset)' }),
    el('button', { type: 'button', text: 'Load', onclick: () => { loadPreset(PRESETS[0]); toggleLayoutsMenu(false); } }),
  ]));
  // GET /api/lane-planner/layouts only returns { name, savedAt } pairs
  // (not the layout body itself) - a Load click fetches that one layout by
  // name from GET /api/lane-planner/layouts/:name.
  const res = await apiFetch('/api/lane-planner/layouts');
  if (!res.ok && !MOCK_ENABLED) {
    showApiError('Could not load saved layouts from /api/lane-planner/layouts.');
  }
  const saved = (res.ok && res.json && res.json.layouts) || [];
  for (const item of saved) {
    rows.push(el('div', { class: 'lp-layouts-menu__row' }, [
      el('span', { text: item.savedAt ? `${item.name} (saved ${item.savedAt})` : item.name }),
      el('span', {}, [
        el('button', {
          type: 'button',
          text: 'Load',
          onclick: async () => {
            const loadRes = await apiFetch(`/api/lane-planner/layouts/${encodeURIComponent(item.name)}`);
            if (!loadRes.ok || !loadRes.json) {
              if (!MOCK_ENABLED) showApiError(`Could not load the saved layout "${item.name}".`);
              return;
            }
            applySavedLayout(loadRes.json);
            toggleLayoutsMenu(false);
          },
        }),
        el('button', {
          type: 'button',
          class: 'lp-layouts-menu__delete',
          text: 'Delete',
          onclick: async () => {
            await apiFetch(`/api/lane-planner/layouts/${encodeURIComponent(item.name)}`, { method: 'DELETE' });
            toggleLayoutsMenu(true);
          },
        }),
      ]),
    ]));
  }
  rows.push(el('div', { class: 'lp-layouts-menu__row' }, [
    el('button', {
      type: 'button',
      text: 'Save current as...',
      onclick: async () => {
        const name = window.prompt('Save this layout as (lowercase letters, digits, hyphens):');
        if (!name) return;
        if (!LAYOUT_NAME_RE.test(name)) {
          window.alert(`"${name}" is not a valid layout name.\n\n${LAYOUT_NAME_HELP}`);
          return;
        }
        // PUT /api/lane-planner/layouts/:name saves the request body AS the
        // layout object directly (symmetric with GET .../:name returning it
        // directly) - not wrapped in { name, layout }.
        const putRes = await apiFetch(`/api/lane-planner/layouts/${encodeURIComponent(name)}`, {
          method: 'PUT',
          body: JSON.stringify(toApiLayout(buildLayout())),
        });
        if (!putRes.ok && !MOCK_ENABLED) {
          const reason = (putRes.json && putRes.json.error) || 'Save failed.';
          showApiError(`Could not save layout "${name}": ${reason}`);
        }
        toggleLayoutsMenu(true);
      },
    }),
  ]));
  panel.innerHTML = '';
  rows.forEach((r) => panel.appendChild(r));
}

// ---------------------------------------------------------------------
// Write dialog
// ---------------------------------------------------------------------

function initWriteDialog() {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('write-dialog'));
  const openBtn = document.getElementById('open-write-dialog-btn');
  const closeBtn = document.getElementById('close-write-dialog-btn');
  const previewBtn = document.getElementById('write-preview-btn');
  const confirmBtn = document.getElementById('write-confirm-btn');
  const targetSelect = /** @type {HTMLSelectElement} */ (document.getElementById('target-dir-select'));
  const existingField = document.getElementById('existing-plan-field');
  const existingSelect = /** @type {HTMLSelectElement} */ (document.getElementById('existing-plan-select'));
  const statusLine = document.getElementById('write-status-line');
  const previewPre = document.getElementById('write-preview-pre');
  const reportBox = document.getElementById('write-report');
  const resultBox = document.getElementById('write-result');

  function setStatus(text, tone) {
    if (!statusLine) return;
    statusLine.textContent = text;
    if (tone) statusLine.setAttribute('data-tone', tone);
    else statusLine.removeAttribute('data-tone');
  }

  async function refreshTargets() {
    const res = await apiFetch('/api/lane-planner/targets');
    if (!res.ok && !MOCK_ENABLED) {
      setStatus('Could not load target folders from /api/lane-planner/targets.', 'error');
      return;
    }
    const targets = (res.ok && res.json && res.json.dirs) || [state.targetDocsDir];
    if (targetSelect) {
      targetSelect.innerHTML = '';
      targets.forEach((t) => targetSelect.appendChild(el('option', { value: t, selected: t === state.targetDocsDir ? true : undefined, text: t })));
    }
  }

  async function refreshPlans() {
    if (!existingSelect) return;
    const res = await apiFetch(`/api/lane-planner/plans?dir=${encodeURIComponent(state.targetDocsDir)}`);
    if (!res.ok && !MOCK_ENABLED) {
      setStatus('Could not load existing plans from /api/lane-planner/plans.', 'error');
      return;
    }
    const plans = (res.ok && res.json && res.json.plans) || [];
    existingSelect.innerHTML = '';
    plans.forEach((p) => existingSelect.appendChild(el('option', { value: p.path, text: p.title ? `${p.title} (${p.path})` : p.path })));
    if (plans.length) state.existingPlanPath = plans[0].path;
  }

  openBtn?.addEventListener('click', async () => {
    state.targetDocsDir = targetSelect?.value || state.targetDocsDir;
    resetDialogResults();
    setStatus('Choose a target folder, then preview.');
    dialog.showModal();
    // These run after showModal so the dialog is visibly open while they
    // load; each sets its own error status on failure, which must survive
    // (not be stomped by the generic message set just above).
    await refreshTargets();
    if (state.mode === 'update') await refreshPlans();
  });
  closeBtn?.addEventListener('click', () => dialog.close());

  // A previous preview/confirm's output must never linger once the target,
  // mode, or existing plan changes underneath it: it would show a stale
  // diff, a stale written-paths list, or a stale sha256 next to a fresh
  // request. Reset every result surface back to "not previewed yet".
  function resetDialogResults() {
    if (previewPre) { previewPre.textContent = ''; previewPre.setAttribute('hidden', ''); }
    if (reportBox) reportBox.setAttribute('hidden', '');
    if (resultBox) resultBox.setAttribute('hidden', '');
    const warningsBox = document.getElementById('write-result-warnings');
    if (warningsBox) warningsBox.setAttribute('hidden', '');
    confirmBtn?.setAttribute('disabled', '');
    state.writeDialog.previewSha256 = null;
    state.writeDialog.previewText = '';
  }

  document.querySelectorAll('[data-write-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.getAttribute('data-write-mode');
      state.mode = mode;
      document.querySelectorAll('[data-write-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      if (existingField) existingField.toggleAttribute('hidden', mode !== 'update');
      resetDialogResults();
      setStatus('Choose a target folder, then preview.');
      if (mode === 'update') await refreshPlans();
    });
  });

  targetSelect?.addEventListener('change', async () => {
    state.targetDocsDir = targetSelect.value;
    resetDialogResults();
    setStatus('Choose a target folder, then preview.');
    if (state.mode === 'update') await refreshPlans();
  });
  existingSelect?.addEventListener('change', () => {
    state.existingPlanPath = existingSelect.value;
    resetDialogResults();
    setStatus('Choose a target folder, then preview.');
  });

  function fillReportList(id, items) {
    const ul = document.getElementById(id);
    if (!ul) return;
    ul.innerHTML = '';
    (items || []).forEach((i) => ul.appendChild(el('li', { text: i })));
    if (!items || !items.length) ul.appendChild(el('li', { text: '(none)' }));
  }

  /** Renders one preview response ({ targetPath, exists, sha256, text, diff,
   * report, runTreeCommand, runTreePath }) into the dialog. Shared by a
   * normal Preview click and a 409 write response's embedded fresh preview. */
  function showPreview(data) {
    state.writeDialog.previewSha256 = data.sha256 ?? null;
    state.writeDialog.previewText = data.diff ?? data.text ?? '';
    if (previewPre) {
      previewPre.textContent = state.writeDialog.previewText;
      previewPre.removeAttribute('hidden');
    }
    if (data.report && reportBox) {
      reportBox.removeAttribute('hidden');
      fillReportList('write-report-updated', data.report.updated);
      fillReportList('write-report-appended', data.report.appended);
      fillReportList('write-report-flagged-missing', data.report.flaggedMissing);
      fillReportList('write-report-title-differs', data.report.titleDiffers);
    } else if (reportBox) {
      reportBox.setAttribute('hidden', '');
    }
  }

  /** Every non-2xx response from the Write API carries a JSON body with an
   * `error` string (400 fence/validation, 403 guard, 413 body too large, 503
   * generator module missing); show it verbatim rather than a generic
   * message. */
  function errorTextFrom(res, fallback) {
    return (res.json && res.json.error) || fallback;
  }

  previewBtn?.addEventListener('click', async () => {
    resetDialogResults();
    setStatus('Requesting preview...');
    const layout = toApiLayout(buildLayout());
    const res = await apiFetch('/api/lane-planner/preview', {
      method: 'POST',
      body: JSON.stringify({ layout }),
    });
    if (!res.ok || !res.json) {
      setStatus(errorTextFrom(res, 'Preview failed. Check the target folder and try again.'), 'error');
      return;
    }
    showPreview(res.json);
    setStatus('Preview ready. Review it, then confirm.', 'ok');
    confirmBtn?.removeAttribute('disabled');
  });

  confirmBtn?.addEventListener('click', async () => {
    setStatus('Writing...');
    const layout = toApiLayout(buildLayout());
    const res = await apiFetch('/api/lane-planner/write', {
      method: 'POST',
      body: JSON.stringify({ layout, confirm: true, sha256: state.writeDialog.previewSha256 }),
    });
    if (res.status === 409) {
      // Body is { error, preview }: show the fresh preview and require a
      // new confirm rather than auto-retrying the write.
      const freshPreview = res.json && res.json.preview;
      if (freshPreview) showPreview(freshPreview);
      setStatus(errorTextFrom(res, 'The file changed since the preview. Refreshed the preview above, review it and confirm again.'), 'error');
      return;
    }
    if (!res.ok || !res.json) {
      let fallback = 'Write failed. Nothing was overwritten.';
      if (res.status === 503) fallback = 'Write failed: the generator module is missing.';
      else if (res.status === 403) fallback = 'Write failed: not allowed.';
      else if (res.status === 400) fallback = 'Write failed: the request was rejected (fence or validation).';
      else if (res.status === 413) fallback = 'Write failed: the request body was too large.';
      setStatus(errorTextFrom(res, fallback), 'error');
      return;
    }
    const data = res.json;
    if (resultBox) {
      resultBox.removeAttribute('hidden');
      const ul = document.getElementById('write-result-paths');
      if (ul) {
        ul.innerHTML = '';
        (data.written || []).forEach((p) => ul.appendChild(el('li', { text: p })));
      }
      const scriptPre = document.getElementById('write-result-script');
      if (scriptPre) {
        const exitLine = typeof data.scriptExitCode === 'number' ? `(exit ${data.scriptExitCode})\n` : '';
        scriptPre.textContent = exitLine + (data.scriptOutput || '');
      }
      const warningsBox = document.getElementById('write-result-warnings');
      const warningsList = document.getElementById('write-result-warnings-list');
      if (warningsBox && warningsList) {
        warningsList.innerHTML = '';
        const warnings = data.scriptWarnings || [];
        if (warnings.length) {
          warnings.forEach((w) => warningsList.appendChild(el('li', { class: 'lp-status-line', 'data-tone': 'error', text: w })));
          warningsBox.removeAttribute('hidden');
        } else {
          warningsBox.setAttribute('hidden', '');
        }
      }
      const link = /** @type {HTMLAnchorElement} */ (document.getElementById('write-result-plan-link'));
      if (link && data.planPath) {
        link.href = `file://${data.planPath}`;
        link.textContent = data.planPath;
      }
    }
    if ((data.scriptWarnings || []).length) {
      setStatus('Written, with warnings. Review them below.', 'error');
    } else {
      setStatus('Written.', 'ok');
    }
    confirmBtn.setAttribute('disabled', '');
  });
}

// ---------------------------------------------------------------------
// Global keyboard: Escape clears selection wherever focus is
// ---------------------------------------------------------------------

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && (state.selectedCardId || state.selectedSlotUid)) {
    clearSelection();
    renderAll();
  }
});

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------

function initHeaderFields() {
  document.getElementById('copy-kickoff-btn')?.addEventListener('click', async () => {
    const text = document.getElementById('kickoff-preview')?.textContent || '';
    const ok = await copyText(text);
    announce(ok ? 'Kickoff prompt copied.' : 'Copy failed. Select the text and copy it manually.');
  });
  document.getElementById('layouts-menu-btn')?.addEventListener('click', () => toggleLayoutsMenu());
  document.addEventListener('click', (ev) => {
    const panel = document.getElementById('layouts-menu-panel');
    const btn = document.getElementById('layouts-menu-btn');
    if (!panel || panel.hasAttribute('hidden')) return;
    if (ev.target === btn || panel.contains(/** @type {Node} */ (ev.target))) return;
    toggleLayoutsMenu(false);
  });
}

async function boot() {
  initTheme();
  initHeaderFields();
  initWriteDialog();
  renderAll();
  await pollStatus();
  setInterval(pollStatus, 60000);
}

boot();
