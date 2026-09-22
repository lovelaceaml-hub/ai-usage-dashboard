// @ts-check
/**
 * Lane Planner API access: the in-page ?mock=1 mock, apiFetch,
 * fetchJson and runViewFetchJson. Moved verbatim from app.js by the app.js
 * split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
 */
import * as generatorMod from './generator.js';

// ---------------------------------------------------------------------
// In-page mock (interface contract stand-in until Lane 3 lands)
// ---------------------------------------------------------------------

function mockStatus() {
  const iso = (mins) => new Date(Date.now() + mins * 60000).toISOString();
  return {
    providers: {
      claude: {
        windows: [
          { key: 'seven_day', utilization: 42, resetsAt: iso(60 * 24 * 3) },
          { key: 'five_hour', utilization: 12, resetsAt: iso(90) },
          // seven_day_fable is intentionally absent so Fable reads "unknown".
        ],
      },
      codex: {
        windows: [
          { key: 'primary', utilization: 100, resetsAt: iso(60 * 20) },
          { key: 'spark', utilization: 8, resetsAt: iso(60 * 4) },
          { key: 'spark_weekly', utilization: 8, resetsAt: iso(60 * 24 * 6) },
        ],
      },
      antigravity: {
        windows: [
          { key: 'gemini_bucket', utilization: 31, resetsAt: iso(60 * 5) },
          { key: 'gemini_weekly_bucket', utilization: 20, resetsAt: iso(60 * 24 * 4) },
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
  // The dashboard's own docs folder is deliberately mocked as empty (no
  // PLAN-*.md files), so the "switch to a folder with no plans" fix (clears
  // existingPlanPath, shows "No plans in this folder", disables Preview and
  // Confirm) can be exercised live under ?mock=1 just by picking it as the
  // target folder in update mode.
  if (dir === '/Users/anthony/Projects/ai-usage-dashboard/docs') {
    return { plans: [] };
  }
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
      // Exercises the update-mode lane-id fix (see buildLanesForUpdateMode):
      // this file's Integration lane sits at L2. Assign a critic ("Attack
      // this plan", matches L0) and a researcher with an unmatched title -
      // under the old positional scheme the researcher would land on L2
      // (critic, writer, researcher order) and silently rewrite the file's
      // "### Lane 2: Integration" section; with the fix it gets a new id
      // (L3) instead, and the integration slot itself takes L2 by matching
      // the file's "Integration" title.
      {
        path: `${dir}/PLAN-role-mix-change.md`,
        title: 'Role mix change (integration-titled-lane guard)',
        lanes: [
          { id: 'L0', title: 'Attack this plan' },
          { id: 'L1', title: 'Writer One' },
          { id: 'L2', title: 'Integration' },
        ],
      },
      // Exercises the titleDiffers warning (see showPreview): GET /plans
      // reports this file's L2 as "Integration" (so the board's integration
      // slot matches it), but mockCurrentFileLanes below simulates the file
      // having been renamed on disk since that fetch, so preview reports a
      // titleDiffers mismatch on L2 requiring the second acknowledgement.
      {
        path: `${dir}/PLAN-drift-demo.md`,
        title: 'Drift demo (file changed since /plans fetch)',
        lanes: [
          { id: 'L0', title: 'Attack this plan' },
          { id: 'L1', title: 'Writer One' },
          { id: 'L2', title: 'Integration' },
        ],
      },
    ],
  };
}

/** For update-mode preview/write, the report compares the incoming layout's
 * lane ids/titles against what is actually on disk right now, which can
 * differ from the lanes array a client cached from an earlier GET /plans
 * call (the file may have changed since). This stands in for that fresh
 * read; it is identical to mockPlans() for every mock plan except
 * PLAN-drift-demo.md, which deliberately reports a different L2 title so
 * the titleDiffers flow can be exercised under ?mock=1. */
function mockCurrentFileLanes(targetPath) {
  if (targetPath.endsWith('/PLAN-drift-demo.md')) {
    return [
      { id: 'L0', title: 'Attack this plan' },
      { id: 'L1', title: 'Writer One' },
      { id: 'L2', title: 'Researcher Spike' },
    ];
  }
  const dir = targetPath.slice(0, targetPath.lastIndexOf('/'));
  const rec = mockPlans(dir).plans.find((p) => p.path === targetPath);
  return (rec && rec.lanes) || [];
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
    // Compare the incoming layout's lane ids/titles against a fresh read of
    // the file (mockCurrentFileLanes), not the client's possibly-stale
    // cached /plans lanes: a lane id present in the file with a different
    // title is titleDiffers; absent entirely is appended; present with the
    // same title is updated. A file lane with no corresponding layout lane
    // is flaggedMissing (except Integration, which this layout always has).
    const currentFileLanes = mockCurrentFileLanes(targetPath);
    const currentById = new Map(currentFileLanes.map((fl) => [fl.id, fl.title]));
    const updated = [];
    const appended = [];
    const titleDiffers = [];
    for (const lane of (layout.lanes || [])) {
      const fileTitle = currentById.get(lane.id);
      if (fileTitle === undefined) {
        if (lane.role !== 'integration') appended.push(lane.id);
      } else if (fileTitle === lane.title) {
        if (lane.role !== 'integration') updated.push(lane.id);
      } else {
        titleDiffers.push(`${lane.id} is titled ${fileTitle} in the file but ${lane.title} in this layout`);
      }
    }
    const flaggedMissing = currentFileLanes
      .filter((fl) => String(fl.title || '').trim() !== 'Integration' && !(layout.lanes || []).some((l) => l.id === fl.id))
      .map((fl) => fl.id);
    return {
      targetPath,
      exists: true,
      sha256: sha256Like(text),
      text,
      diff: diffLines.join('\n'),
      report: { updated, appended, flaggedMissing, titleDiffers },
      runTreeCommand,
      runTreePath,
    };
  }
  // New-plan mode normally targets a file that does not exist yet: no prior
  // content to hash or diff against, so sha256, diff, and report are all
  // null. But when the chosen plan id collides with one of the mock's own
  // existing plans (see mockPlans above), report exists: true with a diff,
  // mirroring the real server's overwrite-detection behavior in new mode so
  // the page's overwrite-warning flow (see showPreview) can be verified
  // under ?mock=1 without a live server.
  const targetPath = `${layout.targetDocsDir}/PLAN-${layout.planId}.md`;
  const collidesWithExisting = mockPlans(layout.targetDocsDir).plans
    .some((p) => p.path === targetPath);
  if (collidesWithExisting) {
    const diffLines = [
      `--- a${targetPath}`,
      `+++ b${targetPath}`,
      '@@ mock diff: existing file would be replaced by this new-plan render @@',
      ...text.split('\n').slice(0, 12).map((l) => `+${l}`),
    ];
    return {
      targetPath,
      exists: true,
      sha256: sha256Like(text),
      text,
      diff: diffLines.join('\n'),
      report: null,
      runTreeCommand,
      runTreePath,
    };
  }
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

export function mockPlan(pathStr) {
  const p = pathStr || '/Users/anthony/Projects/docs/PLAN-lane-planner.md';
  const text = `# Lane Planner

## Lanes

Runner: coordinator

### Lane 0: Attack this plan
Setup: Opus 5 \u00b7 high (fallback: Sonnet 5 \u00b7 high) \u00b7 Lane: Claude \u00b7 Review: none
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: controller=none; independent=none
Hygiene: sweep

### Lane 1: Rules and generator
Setup: Gemini 3.8 Flash (High) \u00b7 high (fallback: Sonnet 5 \u00b7 high) \u00b7 Lane: Antigravity \u00b7 Review: controller
Worktree: /Users/anthony/Projects/ai-usage-dashboard
Depends on: L0
Agents: none
Reviewers: controller=Claude/Sonnet 5 \u00b7 high; independent=none
Hygiene: sweep

\`\`\`allowlist
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/generator.js
\`\`\`

### Lane 2: The page
Setup: Gemini 3.8 Flash (High) \u00b7 high (fallback: Sonnet 5 \u00b7 high) \u00b7 Lane: Antigravity \u00b7 Review: controller
Worktree: /Users/anthony/Projects/ai-usage-dashboard
Depends on: none
Agents: none
Reviewers: controller=Claude/Sonnet 5 \u00b7 high; independent=none
Hygiene: sweep

\`\`\`allowlist
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
\`\`\`

### Lane 3: Integration
Setup: Fable 5.1 \u00b7 high \u00b7 Lane: Claude \u00b7 Review: controller + independent
Worktree: shared, single writer
Depends on: L0, L1, L2
Agents: none
Reviewers: controller=Claude/Sonnet 5 \u00b7 high; independent=Claude/Opus 5 \u00b7 high
Hygiene: sweep
`;
  return {
    path: p,
    text,
    sha256: sha256Like(text),
  };
}

export function mockRun(runTreePath) {
  const p = runTreePath || '/Users/anthony/Projects/docs/runs/2026-09-06-lane-planner';
  const idMatch = /\/runs\/([^/]+)$/.exec(p);
  const planId = idMatch ? idMatch[1] : 'lane-planner';
  return {
    runTreePath: p,
    planPath: `/Users/anthony/Projects/docs/PLAN-${planId}.md`,
    lanes: [
      {
        id: 'L0',
        title: 'Attack this plan',
        state: 'landed',
        model: 'opus-5',
        runner: 'coordinator',
        worktree: 'none (read-only)',
        review: 'none',
        dependsOn: [],
        updated: '2026-09-06T05:10:00Z',
      },
      {
        id: 'L1',
        title: 'Rules and generator',
        state: 'running',
        model: 'gemini-3.8-flash',
        runner: 'coordinator',
        worktree: '/Users/anthony/Projects/ai-usage-dashboard',
        review: 'controller',
        dependsOn: ['L0'],
        updated: '2026-09-06T05:12:00Z',
      },
      {
        id: 'L2',
        title: 'The page',
        state: 'running',
        model: 'gemini-3.8-flash',
        runner: 'coordinator',
        worktree: '/Users/anthony/Projects/ai-usage-dashboard',
        review: 'controller',
        dependsOn: [],
        updated: '2026-09-06T05:12:00Z',
      },
    ],
    logs: [
      { file: '2026-09-06T05:00:00Z-L0-launch.md', stamp: '2026-09-06T05:00:00Z', laneId: 'L0', title: 'Launch L0' },
      { file: '2026-09-06T05:10:00Z-L0-landed.md', stamp: '2026-09-06T05:10:00Z', laneId: 'L0', title: 'Landed L0 critique' },
      { file: '2026-09-06T05:12:00Z-L1-launch.md', stamp: '2026-09-06T05:12:00Z', laneId: 'L1', title: 'Launch L1' },
      { file: '2026-09-06T05:12:00Z-L2-launch.md', stamp: '2026-09-06T05:12:00Z', laneId: 'L2', title: 'Launch L2' },
    ],
    board: '/board/lane-planner.html',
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
  if (url.pathname === '/api/lane-planner/plan' && method === 'GET') {
    return { ok: true, status: 200, json: mockPlan(url.searchParams.get('path')) };
  }
  if (url.pathname === '/api/lane-planner/run' && method === 'GET') {
    return { ok: true, status: 200, json: mockRun(url.searchParams.get('path')) };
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

/** Fetches JSON through apiFetch (supporting ?mock=1) and provides .data alias for consumers. */
export async function fetchJson(path, opts) {
  const res = await apiFetch(path, opts);
  return { ...res, data: res.json };
}

/**
 * Adapter for run-view.js, whose fetcher contract is "resolve with the JSON
 * body, reject on a non-2xx or network failure". The page's own fetchJson
 * returns an envelope ({ ok, status, json, data, networkError }) instead,
 * and handing that envelope straight to the run view made every run tree
 * render as "No lanes found" (integration walkthrough, 2026-09-07).
 */
export async function runViewFetchJson(path, opts) {
  const res = await fetchJson(path, opts);
  if (res.networkError) {
    throw new Error('network error');
  }
  if (!res.ok) {
    const msg = (res.data && res.data.error) || `HTTP ${res.status}`;
    const err = new Error(msg);
    // @ts-ignore
    err.status = res.status;
    throw err;
  }
  return res.data;
}

export { LAYOUT_NAME_HELP, MOCK_ENABLED, apiFetch };
