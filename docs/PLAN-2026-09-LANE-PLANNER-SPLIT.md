# Lane Planner app.js split (September 2026)

Plan id: 2026-09-22-lane-planner-split. Status: **COMPLETE 2026-09-22**. All six sections landed. `app.js` went from 5,086 lines to 388, the work lives in eleven focused modules, and the page is byte-identical to its pre-split baseline on all ten parity screenshots and all seven journeys. The freeze on `dashboard/lane-planner/*.js` is lifted. Shipped module map: `docs/HANDOFF.md` ("Lane Planner module map") and `README.md`. Rollback table: the end of the Build log below.

**Goal line (Anthony, 2026-09-22):** "Split the Lane Planner": break `dashboard/lane-planner/app.js` (5,086 lines, the largest file in his tools) into focused modules so agents can change the Lane Planner safely and cheaply, with **no change to what the page looks like or does**.

Origin: efficiency sweep 2026-09-22, Lane 8 finding R-lane-planner (`/Users/anthony/Projects/docs/runs/2026-09-22-efficiency-sweep/research/L8-refactor-tools.md`).

## Fixed decisions

1. Pure code motion. Every function keeps its name, parameters and body. The only allowed body edits are (a) import and export lines, and (b) the two setter substitutions named in Interfaces (Shared state and setters), each with its one added setter function. No renames, no "while we are here" fixes, no formatting sweeps.
2. The page's look and behavior are the authority. `index.html`, `style.css` and `team-chart.css` do not change. The live page at http://127.0.0.1:8990/lane-planner must look and act the same before and after, on desktop and at phone width.
3. `app.js` stays the page's only entry script and keeps exporting every name it exports today (re-exports are fine), so `index.html` and the existing tests need no import changes.
4. The collector serves `dashboard/` straight from `/Users/anthony/Projects/ai-usage-dashboard`, so **merging to main is the release**. Each section works in its own worktree and merges only after its checks pass. Rollback follows "Release, rollback and caching" below; from Section 2 on, static files are served with `Cache-Control: no-cache`, so a merge or revert takes effect on the next page load with no restart.
5. Tests first: source-text assertions that name `app.js` are moved onto the whole module set before any code moves, without weakening what they check.

## Interfaces (settled, every section follows them; revised 2026-09-22 after Lane 0)

Every fact in this section was taken from app.js at the code baseline `c92a186` by Section 1's own statement splitter (157 top-level statements), not estimated. Line ranges refer to that commit.

### Target modules

All in `/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/`:

- `teams.js`: `TEAM_DEFAULTS`, team helpers and plan-team parsing (23 to 160). Imports only `./catalog.js` and nothing from any split module, so it is acyclic by rule and `state.js` may call `makeTeam()` while it loads (Lane 0 finding 3).
- `util.js`: small helpers (234 to 362).
- `focus.js`: focus preservation, API error banner, copy helper (363 to 580).
- `api.js`: in-page mock and `apiFetch`, `fetchJson`, `runViewFetchJson` (581 to 1063).
- `state.js`: `state`, the slot sequence counter, `makeSlot`, model helpers, `runtimeLabelForModelId`, the initial state and `slotRegistry` (1064 to 1203).
- `layout.js`: layout assembly (1204 to 1831).
- `warnings.js`: warnings and override translation (1832 to 2002).
- `pool-badges.js`: pool badges and countdowns, with `countdownNodeRefs` and `countdownTimerHandle` (2003 to 2106).
- `board.js`: selection, find, assign, fallback, model tray and touch drag (with `touchGhost`), single-slot rendering and board rendering including `render()` (2107 to 3477), as **one** module. These four ranges call each other in both directions; for a pure-motion pass they stay together (Lane 0 finding 8). Splitting board.js further is a later, separate plan.
- `layouts-menu.js`: layouts menu (3523 to 4271).
- `write-dialog.js`: lane title gate and write dialog (4272 to 4888).
- `app.js` keeps: imports; run-view and chart mounting with their top-level dynamic imports, the chart and run-view `let`s and `setChartInstanceForTests` (162 to 233); status polling and theme toggle (3478 to 3522); the global keydown listener and plan title fields (4889 to 4953); `boot()` and its call (4954 to 5064); and the export block.

### Module contracts

"Imports" and "Must export" are the cross-module names each module's moved code uses, computed from c92a186 by identifier matching. The writer confirms each against the moved code: a missing import still passes `node --check` but throws when the code runs, which the tests, the load-effects test and the journeys catch.

| Module | Imports from split modules | Must export for other modules | app.js re-exports from it | Mutable module state | Load-time effects |
|---|---|---|---|---|---|
| teams | none (catalog.js only) | TEAM_DEFAULTS, makeTeam, migrateLayout, parsePlanTeams | makeTeamFallback, parsePlanTeams | none | `TEAM_DEFAULTS` reads `catalogMod.TEAM_DEFAULTS` |
| util | none | PLAN_ID_HELP, announce, el, planIdFromPath, planIdFromPlanText, validatePlanId | none | none | none |
| focus | util | clearApiError, copyText, currentFocusKey, restoreFocus, showApiError | resolveFocusKey | none | `PRESET_LOAD_KEYS` built from catalog `PRESETS` |
| api | state | LAYOUT_NAME_HELP, MOCK_ENABLED, apiFetch, fetchJson, runViewFetchJson | fetchJson, mockPlan, mockRun, runViewFetchJson | savedLayoutsMock | `savedLayoutsMock = new Map()`, `MOCK_ENABLED` reads `window.location.search`, `MUTATING_METHODS` |
| state | teams | coordinatorModels, defaultEffortFor, defaultIntegrationTeamId, defaultTeamId, makeSlot, modelById, nonCoordinatorModels, runtimeLabelForModelId, slotRegistry, state | makeSlot, state | state, nextSlotSeq, slotRegistry | `defaultCoordinator` from `coordinatorModels()`; `state = {...}` calls teams' `makeTeam()` and `todayStamp()`; `slotRegistry = new Map()` |
| layout | state, warnings, teams | buildLayout, buildLayoutForSave, toApiLayout, toSavedLayoutPayload | the same four | none | none |
| warnings | state, util, board | isOverridden, keepWarning, renderWarningBadges, resolveOverrideSlotId, stableSlotUidForWireSlotId, translateWireOverridesToStable | swapSlotWithFallback | none | none |
| pool-badges | state | countdownNodeRefs, poolBadgeInfo, restartCountdownTick, setCountdownNodeRefs (added in Section 3) | formatResetCountdown, poolBadgeInfo, serverCountdownText, tickCountdownNodes | countdownNodeRefs, countdownTimerHandle | none |
| board | state, util, focus, pool-badges, warnings, teams, layout, app | addTeam, clearSelection, findSlot, handleChartLayoutChange, initChartMode, initView, renderAll, renderPreview, writeStatusFor | VIEW_KEY, addTeam, applyChartMode, applyView, assignToSlot, defaultFallbackFor, deleteTeam, findSlot, handleChartLayoutChange, initView, ownedPathsDisabledFor, removeLastRemovableSlot, renderTeamsStrip, writeStatusFor | touchGhost | none |
| layouts-menu | state, teams, board, warnings, layout, app, util, focus, api | isBoardNotEmpty, loadPlanIntoBoard, parsePlanLanes, toggleLayoutsMenu | applySavedLayout, isBoardNotEmpty, loadPlanIntoBoard, loadPreset, parsePlanLanes, stubParsePlanLanes | none | none |
| write-dialog | state, focus, util, api, board, layouts-menu, layout | initWriteDialog | none | none | none |
| app (entry) | api, state, focus, board, util, layouts-menu, write-dialog, layout | chartInstance, chartMode, computeDefaultRunTreePath, runViewInstance, syncPlanIdValidity, setChartMode (added in Section 4) | keeps every other name of the 46 | runViewMountFn, teamChartMountFn, runViewInstance, chartInstance, chartMode | dynamic import of `./run-view.js`, dynamic import of `./team-chart.js` (both top-level await, unchanged), the document keydown listener, then `boot()` last |

### Shared state and setters (Lane 0 finding 2)

A module-level `let` lives in its owner module (table above). Other modules read it through the ES live binding (`import { state } from './state.js'`). At c92a186 exactly two statements assign a `let` that will live in a different module; each becomes a setter call, and these are the only body edits besides import and export lines:

1. `renderTray` (board.js) assigns `countdownNodeRefs` (pool-badges.js): `countdownNodeRefs = freshCountdownRefs;` becomes `setCountdownNodeRefs(freshCountdownRefs);`, with `export function setCountdownNodeRefs(refs) { countdownNodeRefs = refs; }` added to pool-badges.js. Made in **Section 3**, the first section in which owner and writer live in different files (renderTray is still in app.js then).
2. `applyChartMode` (board.js) assigns `chartMode`, which stays in app.js with `chartInstance`, `runViewInstance` and `setChartInstanceForTests`: `chartMode = mode === 'live' ? 'live' : 'planned';` becomes `setChartMode(mode === 'live' ? 'live' : 'planned');`, with `export function setChartMode(mode) { chartMode = mode; }` added to app.js. Made in **Section 4**.

`state` and `nextSlotSeq` are assigned only inside state.js's own range, so the `setState` and slot-counter setter this plan first proposed are not needed and must not be added. Each substitution and its added setter go into `scripts/check-lane-planner-split.allow.json` in the section that makes them; the allowlist is otherwise empty.

### Load order and load-time effects (Lane 0 findings 3 and 7)

This replaces the earlier rule "only boot() starts work", which was inaccurate. Loading the page runs exactly the effects in the table's last column, and after the split it must run exactly those and no more:

- `teams.js`, `util.js`, `focus.js`, `api.js`, `state.js` and `pool-badges.js` sit below the one allowed cycle: none of them may import a module that imports it back.
- The one allowed cycle is {app, board, warnings, layout, layouts-menu, write-dialog}. Inside it no module reads or calls another member's binding while it loads, only inside functions. At c92a186 the only cross-module read during loading is `state = {...}` calling `makeTeam()`, which is why `teams.js` must stay acyclic.
- app.js is the entry, so its dependencies finish loading before its own body runs; `boot()` stays its last statement.
- Enforced by the load-effects test (Section 2): a fresh import of the whole graph in mock mode with instrumented document and window listeners, timers, `fetch` and dynamic imports must record exactly the list in `tests/fixtures/lane-planner-split/load-effects.json`, which Section 2 records on the untouched tree before any move.

### Test isolation (Lane 0 finding 4)

`freshApp()` in `tests/lane-planner-page.test.js` re-imports app.js with a new `?t=` so each test gets untouched state. After the split that alone would share `state.js` and every other split module across tests. Settled design: a test-only Node resolve hook, `tests/helpers/lane-planner-fresh-graph.mjs` (`module.registerHooks`, available in the repo's Node 24), registered by the page test, copies the importing module's `?t=` onto every **split** module it imports (the manifest list) and onto nothing else. Each `freshApp()` then gets a complete fresh copy of app.js and every split module, while the six existing sibling modules (catalog, dialogs, generator, rules, run-view, team-chart) stay shared across tests exactly as today. No production code changes for tests, and no reset function is added. A test proves it: two `freshApp()` calls return different `state` objects and distinct `state.js` module instances.

### Destination manifest (Lane 0 findings 8 and 10)

`scripts/check-lane-planner-split.manifest.json` maps each baseline line range above to its destination module. The checker gains `--manifest <file>`: every baseline statement must sit in its assigned module, and statements assigned to a module a later section creates must still be in app.js. This exact placement check replaces the earlier "app.js shrinks by roughly N lines" gates.

### Journeys and screenshot parity (Lane 0 finding 10)

`docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs` extends Section 1's `capture.mjs` (same headless Chrome over the DevTools protocol, throwaway profile, never clicks Save, Delete or Confirm). Fixed conditions: `?mock=1`; `Date` frozen at 2026-09-22T12:00:00Z before any page script runs (`Page.addScriptToEvaluateOnNewDocument`); desktop 1280 by 800 and phone 375 by 812, scale 1; dark color scheme and reduced motion as in capture.mjs. It records seven journeys as DOM facts in `journeys.json`:

1. Keyboard: open the layouts menu, Escape closes it and returns focus; select a card, Escape clears the selection.
2. Dialog: open the write dialog, read the lane-title gate text, cancel closes it.
3. Drag: mouse-drag a model card onto the first empty slot; record every slot's model id.
4. Touch: the same with touch events at phone width.
5. Preset: load "Last run shape"; record team count, every slot's model id and effort, and the warning count and texts.
6. Write preview: after the preset, open the write dialog's preview; record the SHA-256 of the plan markdown and of the kickoff prompt.
7. Chart: open the team chart and switch planned and live; record node and edge counts.

It also takes the ten screenshots (same five states and two widths as Section 1) and compares them with a baseline: a screenshot fails when more than 0.1 percent of its pixels differ by more than 8 in any color channel. `--record <dir>` writes a baseline; `--compare <dir>` exits nonzero on any journey fact that differs or any screenshot over the threshold. Section 2 records the baseline in `baseline/fixed/` on the untouched tree before any move.

### Release, rollback and caching (Lane 0 finding 11)

- Known-good points: `c92a186` (code baseline) and Section 1's merge, whose `dashboard/` is identical to it. Each section records its merge commit in the Build log when it merges.
- Before the next section merges: `git revert -m 1 <that section's merge commit>` alone.
- After later sections have merged: revert newest first, down to and including the target section. Later sections import earlier modules, so reverting an older section alone would leave broken imports.
- After any merge or rollback: a cold-load check, `journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url http://127.0.0.1:8990/lane-planner?mock=1` with its fresh Chrome profile, plus `npm test`.
- Caching: at c92a186 static responses carry no cache header (only JSON API responses send `no-store`). Section 2 adds `Cache-Control: no-cache` to the static file responses in `collector/lib/http-server.js`, so every page load revalidates every module and never mixes old and new files after a merge or revert. The collector restarts once for this change: `launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector`.

### Text rule

Files carry no em dash or en dash characters (the existing page test enforces this).

## Verification commands (every section, run from its worktree)

```
node --test tests/lane-planner-*.test.js        # all pass; count never drops below the previous section's count (486 after Section 1); includes the load-effects and isolation tests from Section 2 on
npm test                                        # all pass; count never drops below the previous section's count (792 after Section 1)
for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done
node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json   # from Section 2 on: every baseline statement exactly once, in its assigned module, identical except the allowlisted setter substitutions
node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url <worktree static server or live page>?mock=1   # from Section 2 on: all seven journeys and ten screenshots match
git diff --stat main -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css   # must be empty
```

A worktree's page is served for `journeys.mjs` by a temporary local static server over that worktree's `dashboard/` (as Section 1 did for its screenshots); after a merge the same command runs against the live page at http://127.0.0.1:8990/lane-planner?mock=1.

## Model, effort, agent and reviewer choices

| Role | Choice | Why |
|---|---|---|
| Plan author | Opus 5 (the planning chat) | Routing table: plan authoring |
| Writer, Sections 1 to 5 | **Claude lane, Opus 5 · high (Anthony's override, 2026-09-22: "Right now, Opus writes")**. Routing-table default was the Codex lane via `codex-dispatch`, executor `gpt-5.6-luna` · high | Routing table default implementer. Codex primary read 90 percent on 2026-09-22 and refills Saturday at 3:45 AM; if it reaches 100 percent mid-section, the section spills to Sonnet 5 · high as a Claude helper in the same worktree (Antigravity's headless gate cannot read worktree files, so Gemini is skipped as a writer) |
| Section reviews | Claude Sonnet 5 · high, read-only, after a Haiku 4.5 · low hygiene sweep | The writer never grades its own work. The routing row for Claude-written diffs is `gpt-5.6-terra` · high; Codex primary is at 90 percent, so the row's alternate, Sonnet 5, reviews |
| Completion review | Claude Sonnet 5 · high | Local internal tool: one landing round per the blast-radius rule; no Opus without a named reason |
| Plan critic (Lane 0) | Codex `gpt-5.6-sol` · high, read-only (fallback Sonnet 5 · high if Codex is at 95 percent or more) | Plan-review gate: three or more sections |
| Visual baseline and parity | The coordinating Claude chat, with the in-app browser | Luna cannot drive a browser; screenshots are coordinator glue |

Runner: sequential. Every section edits `app.js`, so there is one writer at a time and no independent lanes besides Lane 0.

## Lanes and sections

### Lane 0: Plan critic
Setup: frontier · high · Lane: Codex (read-only) · Review: none
  Codex: gpt-5.6-sol · high (fallback: Claude Sonnet 5 · high)
Worktree: none, read-only
Depends on: none (launches alongside Section 1)
Agents: none
Reviewers: none (this lane is the critic)

Argue against this plan: missing decisions, unsafe assumptions, untestable acceptance, rollback gaps, and sections too ambiguous for Luna. Write findings to `docs/runs/2026-09-22-lane-planner-split/research/L0-critique.md`. Advice only; accepted findings become revised sections before the completion review.

### Section 1: Safety net before any code moves
Setup: frontier · high (fallback: balanced · high) · Lane: Claude (Opus 5 writes, Anthony's override 2026-09-22) · Review: controller
  Claude: Opus 5 · high (fallback: Sonnet 5 · high)
  Codex: gpt-5.6-sol · high, executor gpt-5.6-luna · high (fallback: gpt-5.6-terra · high)
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S1
Depends on: none
Agents: none
Reviewers: controller=Claude Sonnet 5 · high; independent=none
Hygiene: Haiku 4.5 · low sweep before review

1. In `tests/lane-planner-page.test.js`, change every assertion that reads `app.js` source text (about 46, through `readAll().js`) to read the concatenation of all `dashboard/lane-planner/*.js` files instead, with an unchanged pattern, so moving code between files cannot break or weaken them. Extend the "node --check" and "no em or en dash" tests to every `dashboard/lane-planner/*.js` file. Keep the test that `/lane-planner` serves a page referencing `/lane-planner/app.js`.
2. Add `scripts/check-lane-planner-split.mjs <baseline-sha>`: reads app.js at the baseline commit with `git show`, lists its top-level `function`, `async function` and `const` declarations, and checks that each appears exactly once across `dashboard/lane-planner/*.js` with an identical body after whitespace normalization, reporting any difference. It accepts a small allowlist file of expected setter substitutions. Add a behavior test for the checker (a fixture with one moved function passes, one edited function fails).
3. Coordinator glue (not Luna): screenshots of http://127.0.0.1:8990/lane-planner at desktop width and 375 px phone width in five states (empty board, a preset loaded, layouts menu open, write dialog open, team chart), saved in `docs/runs/2026-09-22-lane-planner-split/baseline/`.

Acceptance: both test commands pass with at least 470 lane-planner and 776 full-suite tests; `APP_JS_PATH` is read only by the file-exists and node-check tests, every source-text assertion reads the whole module set; the checker's self-test passes; ten baseline screenshots exist. Undo: git revert.

### Section 2: Finish the safety net, then move teams, helpers, focus handling, mock API and state
Setup: frontier · high (fallback: balanced · high) · Lane: Claude (Opus 5 writes, Anthony's override 2026-09-22) · Review: controller
  Claude: Opus 5 · high (fallback: Sonnet 5 · high)
  Codex: gpt-5.6-sol · high, executor gpt-5.6-luna · high (fallback: gpt-5.6-terra · high)
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S2
Depends on: Section 1 merged
Agents: none
Reviewers: controller=Claude Sonnet 5 · high; independent=none
Hygiene: Haiku 4.5 · low sweep before review

Part A, on the untouched tree and committed before any code moves (each item is specified in Interfaces):

1. Test isolation hook `tests/helpers/lane-planner-fresh-graph.mjs`, registered by `tests/lane-planner-page.test.js`, plus the test that two `freshApp()` calls get distinct `state` objects and `state.js` instances.
2. Load-effects test and its fixture `tests/fixtures/lane-planner-split/load-effects.json`, recorded now from the untouched graph.
3. Checker `--manifest` mode, `scripts/check-lane-planner-split.manifest.json` (all eleven modules and app.js), and behavior tests: a statement in the wrong module fails; a statement for a module a later section creates must still be in app.js; the current tree passes.
4. `docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs`, and its baseline recorded with `--record docs/runs/2026-09-22-lane-planner-split/baseline/fixed`.
5. `Cache-Control: no-cache` on static responses in `collector/lib/http-server.js`, with a collector test that checks the header on `/lane-planner/app.js`; after merge, restart the collector once and confirm the header on the live page.

Part B, the moves: create `teams.js`, `util.js`, `focus.js`, `api.js` and `state.js` from the line ranges in Interfaces, with the imports and exports in the contract table; app.js imports them and re-exports every name it exported before. No setter substitution is needed in this section, so the allowlist stays empty.

Acceptance: all verification commands pass; the manifest check passes with those five modules created and every other statement still in app.js; the allowlist is empty; the load-effects test matches the fixture; all seven journeys and ten screenshots match `baseline/fixed`; at least 486 lane-planner and 792 full-suite tests pass, plus the new ones; after merge and the collector restart, `curl -sI http://127.0.0.1:8990/lane-planner/app.js` shows `Cache-Control: no-cache` and the cold-load check passes. Undo: revert the section's merge (Part A's test tooling and cache header are safe to keep).

### Section 3: Move team and layout assembly, warnings and pool badges
Setup: frontier · high (fallback: balanced · high) · Lane: Claude (Opus 5 writes, Anthony's override 2026-09-22) · Review: controller
  Claude: Opus 5 · high (fallback: Sonnet 5 · high)
  Codex: gpt-5.6-sol · high, executor gpt-5.6-luna · high (fallback: gpt-5.6-terra · high)
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S3
Depends on: Section 2 merged
Agents: none
Reviewers: controller=Claude Sonnet 5 · high; independent=none
Hygiene: Haiku 4.5 · low sweep before review

Create `layout.js`, `warnings.js` and `pool-badges.js` (teams moved in Section 2). The countdown variables move with `pool-badges.js`, which gains `setCountdownNodeRefs`; `renderTray`, still in app.js, makes setter substitution 1. Both go in the allowlist. Acceptance: all verification commands pass; the manifest check passes with these three added; the allowlist holds exactly substitution 1 and its setter; load effects, journeys and screenshots match. Undo: revert the section's merge (see Release, rollback and caching).

### Section 4: Move selection, tray, slot and board rendering
Setup: frontier · high (fallback: balanced · high) · Lane: Claude (Opus 5 writes, Anthony's override 2026-09-22) · Review: controller
  Claude: Opus 5 · high (fallback: Sonnet 5 · high)
  Codex: gpt-5.6-sol · high, executor gpt-5.6-luna · high (fallback: gpt-5.6-terra · high)
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S4
Depends on: Section 3 merged
Agents: none
Reviewers: controller=Claude Sonnet 5 · high; independent=none
Hygiene: Haiku 4.5 · low sweep before review

Create `board.js` from 2107 to 3477 as one module (selection, find, assign, fallback, tray, touch drag with `touchGhost`, slot rendering, board rendering and `render()`). app.js gains `setChartMode`, and `applyChartMode` makes setter substitution 2; both go in the allowlist. Rendering code is where a careless move shows, so the journeys and screenshot comparison are the deciding check here. Acceptance: all verification commands pass; the manifest check passes with board added; the allowlist holds exactly substitutions 1 and 2 and their setters; load effects, journeys and screenshots match. Undo: revert the section's merge (see Release, rollback and caching).

### Section 5: Move the layouts menu and the write dialog
Setup: frontier · high (fallback: balanced · high) · Lane: Claude (Opus 5 writes, Anthony's override 2026-09-22) · Review: controller
  Claude: Opus 5 · high (fallback: Sonnet 5 · high)
  Codex: gpt-5.6-sol · high, executor gpt-5.6-luna · high (fallback: gpt-5.6-terra · high)
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S5
Depends on: Section 4 merged
Agents: none
Reviewers: controller=Claude Sonnet 5 · high; independent=none
Hygiene: Haiku 4.5 · low sweep before review

Create `layouts-menu.js` and `write-dialog.js`. What remains in app.js is exactly its manifest statements: imports, run-view and chart mounting, status polling, theme, the global keydown listener, plan title fields, `boot()` and the export block. Acceptance: all verification commands pass; the manifest check passes with every module created; the allowlist is unchanged from Section 4; load effects, journeys and screenshots match. Undo: revert the section's merge (see Release, rollback and caching).

### Section 6: Verify, document, back up
Setup: frontier · high (fallback: balanced · medium) · Lane: Claude · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-terra · high, read-only
  Antigravity: gemini-3.8-flash-high · high
Worktree: shared, single writer, /Users/anthony/Projects/ai-usage-dashboard main
Depends on: Sections 1 to 5 merged, Lane 0 findings resolved
Agents: none
Reviewers: controller=Claude Sonnet 5 · high (completion); independent=none
Hygiene: Haiku 4.5 · low sweep before review

Real walkthrough on desktop and at phone width (AGENTS.md verification list), the cold-load check against the live page, side-by-side screenshots against the baseline shown to Anthony, a module map (the Interfaces contract table, updated to what shipped) added to `docs/HANDOFF.md` and `README.md`, the merge commit of every section listed in the Build log for rollback, AGENTS.md active-plan line updated, private remote visibility confirmed and main pushed, worktrees and lane branches removed, ledger rows written. Acceptance: all verification commands pass on main; Anthony has seen the side-by-side; `git status` clean; remote at the same commit.

## Build log

- 2026-09-22: Plan drafted by Claude (Opus 5) in the efficiency sweep chat after Anthony chose "Split the Lane Planner". Provisional completion-review baseline: `/Users/anthony/Projects/ai-usage-dashboard` at `c92a186` (main, clean, level with origin); `node --test tests/lane-planner-*.test.js` 470 of 470, `npm test` 776 of 776. Section 1 confirms or re-records this immediately before its first edit. Not started.
- 2026-09-22T12:00Z: Anthony chose **Steps** and "Right now, Opus writes". Lane change recorded before any section starts: Sections 1 to 5 move from the Codex lane (Luna) to the Claude lane with Opus 5 · high as writer (explicit override of the routing row, not re-litigated). Section reviews: Sonnet 5 · high read-only (Terra is the row for Claude-written diffs; Codex primary 90 percent, so its alternate). Lane 0 critic unchanged. Section 1 chat started by the planning chat per lane-handoff.
- 2026-09-22T12:55Z: **Section 1 landed** (Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S1`, branch `lane/2026-09-22-lane-planner-split/S1`). Baseline re-confirmed before the first edit: 470 of 470 and 776 of 776 at 249fd25 (dashboard/ identical to c92a186). Shipped: page-test source-text assertions read app.js plus every split module (six pre-existing siblings excluded, see deviation 1); `node --check` and no-dash tests over every lane-planner `.js` file; a test locking app.js's 46 exports at c92a186; `scripts/check-lane-planner-split.mjs` with an empty allowlist and 13 behavior tests; ten mock-mode baseline screenshots plus a repeatable capture script (`docs/runs/2026-09-22-lane-planner-split/baseline/`). After: 486 of 486 lane-planner, 792 of 792 full suite, checker OK on c92a186 (157 top-level statements), no page file changed. Hygiene Haiku 4.5 · low clean; review Sonnet 5 · high PASS with one should-fix corrected (checker now fails any assignment to a `let` owned by another module). Setup line was accurate. Record: `docs/runs/2026-09-22-lane-planner-split/lanes/S1.md`.
  - Deviation 1: "all dashboard/lane-planner/*.js" was read as app.js plus new split modules; the literal reading would weaken positive assertions and break two negative ones (L0 finding 1).
  - Deviation 2: the checker covers every top-level statement (lets, the initial `state = {...}`, the keydown listener, `boot();`), keeps literal whitespace exact, and fails unlisted additions and foreign `let` assignments (L0 findings 5, 6; review finding 2).
  - Deviation 3: screenshots are `?mock=1` from a temporary static server over the same files, because the live collector at 127.0.0.1:8990 froze for 30+ minutes during the section (its main loop stuck in a Claude transcript stat loop; filed as a separate task, not this plan's scope). Live set still to be captured into `baseline/live/` with the same script. Parity comparisons in Sections 4 and 6 should use the mock set and ignore countdown numbers.
  - Lane 0 (gpt-5.6-sol · high, read-only) landed: `docs/runs/2026-09-22-lane-planner-split/research/L0-critique.md`. Resolved in Section 1: findings 1, 5, 6, 9, and part of 10 (mock-mode screenshots). **Open, must be settled in the plan before Section 2 starts:** finding 2 (`countdownNodeRefs` and `chartMode` are assigned outside their future owners; add setters and allowlist entries), finding 3 (state.js would call layout.js's `makeTeam()` at load time; the suggested fix is an acyclic `teams.js` for lines 23 to 160), finding 4 (the tests' `?t=` cache-busting re-runs only app.js, so split modules keep state between "fresh" imports; pick a reset or per-test module-graph design), finding 7 (the "only boot() starts work" rule is inaccurate; list the load-time effects), finding 8 (per-module contract table; consider keeping assign, tray, slot and board together), finding 10 rest (exact line-count gates, scripted journeys), finding 11 (rollback order after later merges, static cache policy). Note 12 (parser scope) is rejected: the checker has no dependency and its self-test proves it reads every current lane-planner file completely.

- 2026-09-22T16:13Z: **Plan revised before Section 2** (Claude Opus 5, at Anthony's request), resolving every open Lane 0 finding. Facts were taken from app.js at c92a186 with Section 1's statement splitter (157 top-level statements), not estimated:
  - Finding 2 (assignments to imported `let`s): exactly two exist, `renderTray` writing `countdownNodeRefs` and `applyChartMode` writing `chartMode`. Settled as setters `setCountdownNodeRefs` (pool-badges.js, substitution made in Section 3) and `setChartMode` (app.js, Section 4), both allowlisted where made. `state` and `nextSlotSeq` are only assigned inside state.js, so the earlier `setState` and slot-counter setter are dropped.
  - Finding 3 (load-time cycle): lines 23 to 160 become an acyclic `teams.js` (imports only catalog.js) and move in Section 2 with state.js. The only cross-module read during loading at c92a186 is `state = {...}` calling `makeTeam()`.
  - Finding 4 (test isolation): a test-only Node resolve hook copies `freshApp()`'s `?t=` onto every split module and nothing else; the six sibling modules stay shared as today; no production reset function.
  - Finding 7 (load-time effects): the "only boot() starts work" rule is replaced by the exact effects list in the contract table and a load-effects test with a fixture recorded on the untouched tree.
  - Finding 8 (module contracts): a contract table (imports, exports, app.js re-exports, mutable state, load-time effects) replaces bare line ranges; assign, tray, slot and board ranges become one `board.js` (they call each other in both directions). One allowed cycle remains, {app, board, warnings, layout, layouts-menu, write-dialog}, with no cross-member access while loading.
  - Finding 10 rest (exact gates, journeys): "shrinks by roughly N lines" and "under 700 lines" are replaced by a destination manifest checked by the checker's new `--manifest` mode; seven scripted journeys plus ten screenshots under a frozen clock and fixed viewports, with a 0.1 percent pixel threshold, recorded on the untouched tree in Section 2.
  - Finding 11 (rollback and caching): single-section revert before the next merge, newest-first cascade after later merges, a cold-load check after any merge or rollback, and `Cache-Control: no-cache` on static responses (the collector sends none today), added in Section 2 with one collector restart.
  - Section changes: Section 2 gains Part A (the five safety-net items above, on the untouched tree) before its moves and now also moves teams.js; Section 3 no longer moves team helpers and makes substitution 1; Section 4 creates one board.js and makes substitution 2; Sections 5 and 6 use the manifest instead of line counts. Setup lines and Anthony's "Opus writes" override are unchanged. Section 2 is larger than first planned (Part A tooling), still one chat. Section 2 envelope: `docs/runs/2026-09-22-lane-planner-split/orders/S2-envelope.md`.

- 2026-09-22T16:40Z: **Section 2 landed** (Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S2`, branch `lane/2026-09-22-lane-planner-split/S2`, from main at d9a1cc3 whose `dashboard/` equals c92a186). Gate checked: Section 1 landed and the 16:13Z revision present; main had ef5b0b2 and 6c954dc.
  - Part A, commit 920abda, on the untouched tree before any move: test isolation resolve hook `tests/helpers/lane-planner-fresh-graph.mjs` plus a two-`freshApp()` isolation test; load-effects test with its fixture recorded before the moves (mock and live mode, 12 and 11 ordered effects); checker `--manifest` mode, `scripts/check-lane-planner-split.manifest.json` and six behavior tests; `baseline/journeys.mjs` with its baseline in `baseline/fixed/` (7 journeys, 10 screenshots; two recordings identical, 0 pixels apart); `Cache-Control: no-cache` on static responses with a collector test. 495 of 495 and 802 of 802 after Part A.
  - Part B, commit fa62f18: `teams.js`, `util.js`, `focus.js`, `api.js`, `state.js` moved verbatim from the manifest ranges, import and export lines only; app.js 5,086 to 3,989 lines and re-exports all 46 names; allowlist empty. One missing import (`nonCoordinatorModels`, used behind a spread in `renderSlot`) passed every unit test and was caught by the journeys; fixed before commit, and a permanent import-completeness test now fails on it.
  - After: 497 of 497 lane-planner, 804 of 804 full suite; `node --check` clean; checker with manifest OK (157 statements: app.js 102, teams 5, util 11, focus 8, api 18, state 13); load effects match the fixture; journeys 7 of 7 and screenshots 10 of 10 at 0 differing pixels; page files unchanged.
  - Deviations (details in `docs/runs/2026-09-22-lane-planner-split/lanes/S2.md`): teams.js also imports generator.js (sibling, acyclic), state.js also imports util.js for `todayStamp()`, api.js imports no split module; util.js exports three names beyond the final contract while app.js still uses them; the `/lane-planner` HTML route (lane-planner-api.js, outside the allowlist) still sends no cache header; the S1 self-match checker test now uses the whole module set; journey 1 records that Escape does not close the layouts menu (existing behavior, follow-up filed); journey 4 drags straight down first because the tray allows horizontal pan.
  - Hygiene Haiku 4.5 · low clean; review Sonnet 5 · high **PASS**, notes only (record note corrected). **Deferred review of d9a1cc3: accepted** (resolves Lane 0 findings 2, 3, 4, 7, 8, 10, 11; its facts match c92a186). Setup line was accurate; Section 2 was large but fit one chat.
  - Lesson for Sections 3 to 5: run the journeys before trusting a move; unit tests do not render slots, the tray or the board.
  - Merge commit and live checks: see the next entry.
- 2026-09-22T16:48Z: **Section 2 released.** Merge commit **2d5f358** on main (rollback before Section 3 merges: `git revert -m 1 2d5f358`; Part A's tooling and the cache header are safe to keep). Collector restarted once (`launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector`); `curl -sI http://127.0.0.1:8990/lane-planner/app.js` and `/lane-planner/state.js` show `Cache-Control: no-cache`, `/api/status` keeps `no-store`. Cold-load check against http://127.0.0.1:8990/lane-planner?mock=1: 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels; `npm test` 804 of 804 on main; `PRAGMA quick_check` ok. Not pushed from this chat (background-session rule: no pushes to main); Section 6 pushes. Section 3 next: envelope `docs/runs/2026-09-22-lane-planner-split/orders/S3-envelope.md`.

- 2026-09-22T18:55Z: **Approved exception to the pure-motion freeze, landed on main between Sections 2 and 3** (Claude Opus 5 · high, no worktree, single writer). Anthony lifted his own plan's freeze for one behavior change: Escape now closes the Layouts menu, sets `aria-expanded="false"` and returns focus to `#layouts-menu-btn`. Record: `docs/runs/2026-09-22-lane-planner-split/decisions/followup-layouts-menu-escape.md`.
  - Shipped: a capture-phase `keydown` listener registered by `initHeaderFields` right after its document click listener, guarded on the panel being open and on `isDialogOpen()`, calling `ev.stopPropagation()` then `toggleLayoutsMenu(false)` and focusing the toggle. Capture phase is what puts it ahead of the bubble-phase global selection-clearing Escape without replacing it, so one Escape closes the menu and the next clears a card or slot selection.
  - **Sections 3 to 5, read this before running the checker.** Three parity artifacts moved, each deliberately and each the only change of its kind: (1) `scripts/check-lane-planner-split.allow.json` holds one `substitutions` entry, on `initHeaderFields`, the only non-motion entry there; `initHeaderFields` is in the manifest's app.js range so it never moves, and Section 5 still moves `toggleLayoutsMenu` alone. (2) `baseline/fixed/journeys.json` re-recorded: journey 1 gained a `menuFocused` fact and its `menuClosed` facts changed; the other six journeys and all ten screenshots re-recorded identical, screenshots byte for byte. (3) `tests/fixtures/lane-planner-split/load-effects.json` gained one entry by hand, `document.addEventListener keydown function` after the click entry, in both modes; it was not re-recorded, since the graph has already moved.
  - Journey 1 was also strengthened: it now moves focus into the panel before pressing Escape, so `menuClosed.focus` distinguishes "focus handed back" from "focus never moved". It could not tell those apart before.
  - Verified on main's working tree: `npm test` 809 of 809 (five new page tests); checker with manifest OK at 157 statements with one allowed substitution; load effects match in mock and live; journeys `--compare` 7 of 7 and 10 of 10 at 0 differing pixels; `node --check` clean across collector, dashboard, scripts and tests; `PRAGMA quick_check` ok. Live walkthrough at `http://127.0.0.1:8990/lane-planner` with real Escape keypresses, desktop and 375 px: menu closes, `aria-expanded` goes false, focus returns to the toggle, and the selection-clearing Escape still works on the second press.
  - Observed, not changed: a modal prompt opened over the menu does not close on the tooling's synthesized Escape, reproducing identically on the unmodified app.js at HEAD. Pre-existing, and this change is neutral there by design.
- 2026-09-22T18:55Z: **Section 3 landed** (Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S3`, branch `lane/2026-09-22-lane-planner-split/S3`). Gate checked before any edit: the Build log shows Section 2 landed with merge commit 2d5f358, and main contains 920abda and fa62f18. Branched from main at 50379aa; main then gained the docs-only commit a4f64ee before any edit here, so the branch was reset onto a4f64ee with nothing lost.
  - Commit e9dee65: `layout.js` (baseline 1204 to 1831, 13 statements), `warnings.js` (1832 to 2002, 9) and `pool-badges.js` (2003 to 2106, 9) created from app.js at c92a186, bodies byte-identical, import and export lines only. app.js 3,989 to 3,093 lines and still exports every name it exported at c92a186. Setter substitution 1 made: `renderTray` (still in app.js) calls `setCountdownNodeRefs(freshCountdownRefs)`, and pool-badges.js gained that setter with `countdownNodeRefs`, `countdownTimerHandle` and `COUNTDOWN_TICK_MS`. The allowlist holds exactly those two entries.
  - Imports taken from the moved code, not the table: layout.js pulls `ROLES` (catalog.js), the `generatorMod` namespace (generator.js), `makeTeam` (teams.js), four names from state.js and `resolveOverrideSlotId` from warnings.js; warnings.js pulls `announce`, `el` (util.js), three names from state.js and `findSlot`, `renderAll` from app.js; pool-badges.js pulls only `poolStateFor` (rules.js) and `state` (state.js), so it stays below the one allowed cycle. The contract table's split-module column was correct for all three this time.
  - After: 498 of 498 lane-planner, 805 of 805 full suite; `node --check` clean; checker with manifest OK (157 baseline statements, 158 current with the allowlisted setter; app.js 71, teams 5, util 11, focus 8, api 18, state 13, layout 13, warnings 9, pool-badges 9); load effects match the fixture; journeys 7 of 7 and screenshots 10 of 10 at 0 differing pixels; page files unchanged.
  - Deviation (details in `docs/runs/2026-09-22-lane-planner-split/lanes/S3.md`): `warnings.js` calls `renderAll()`, which the contract gives to board.js but which stays in app.js until Section 4, and `renderAll` is not one of app.js's 46 baseline exports. app.js exports it temporarily; the page test still asserts exact equality, now against the 46 plus an explicit `APP_JS_TEMPORARY_SPLIT_EXPORTS` list, with two guards: a temporary name must really be imported from `./app.js` by a module that has already moved, and it must not overlap the baseline 46. Section 4 must point warnings.js at `./board.js`, drop the export and leave that list empty. Smaller notes: pool-badges.js exports `countdownNodeRefs` for contract compliance although nothing imports it now that the setter exists.
  - Hygiene Haiku 4.5 · low clean; review Sonnet 5 · high **PASS**, no blocking and no should-fix findings, one cosmetic suggestion applied before the merge (the overlap assertion above). The reviewer re-derived the moved bodies itself and reran every command. Coverage note for Sections 4 and 6, pre-existing: `keepWarning` is reached by no unit test and by none of the seven journeys. Setup line was accurate.
  - Merged on top of the approved Escape exception (81c24a2) at Anthony's direction, after that work committed. The allowlist now holds two substitutions, `initHeaderFields` (the exception) and `renderTray` (this section), plus the one addition `setCountdownNodeRefs`. The merge conflicted only in the allowlist and this Build log, both resolved by keeping both sides, and nothing of either change was dropped.
  - Merge commit and live checks: see the next entry.

- 2026-09-22T19:05Z: **Section 3 released.** Merge commit **5c0d95d** on main (rollback before Section 4 merges: `git revert -m 1 5c0d95d`). Merged on top of the approved Escape exception 81c24a2 at Anthony's direction, after a stop-and-ask: that work was uncommitted in the shared main checkout and touched the same three files, so the first merge attempt was refused and nothing of it was stashed, discarded or overwritten. The merge conflicted only in `scripts/check-lane-planner-split.allow.json` and this Build log, both resolved by keeping both sides. Lane rule note for the rest of this plan: a second writer in the shared main checkout is what caused this, and Section 4 must re-check `git log --oneline -1 main` and `git status` before branching.
  - Checks on the merged tree before the merge commit: `node --check` clean on every lane-planner module; checker with manifest OK, 157 baseline statements and 158 current, reporting exactly three notes (substitutions `initHeaderFields` and `renderTray`, addition `setCountdownNodeRefs`); `npm test` 810 of 810; journeys 7 of 7 and screenshots 10 of 10 at 0 differing pixels.
  - Live checks after the merge, no collector restart needed: `curl -sI` shows `Cache-Control: no-cache` on `/lane-planner/app.js`, `/lane-planner/layout.js`, `/lane-planner/warnings.js` and `/lane-planner/pool-badges.js`, and `/api/status` keeps `no-store`. Cold-load check against http://127.0.0.1:8990/lane-planner?mock=1: 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels. `PRAGMA quick_check` ok.
  - Not pushed from this chat (background-session rule: no pushes to main); Section 6 pushes. Section 4 next: envelope `docs/runs/2026-09-22-lane-planner-split/orders/S4-envelope.md`.

- 2026-09-22T20:05Z: **Section 4 landed** (Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S4`, branch `lane/2026-09-22-lane-planner-split/S4`). Gate checked before any edit: the Build log shows Section 3 landed with merge commit 5c0d95d, and main contains e9dee65. Branched from main at daa2bc8 with a clean `git status`; main did not move under this section, and it was re-checked again immediately before the merge.
  - Commit e9dee65's successor **ebdf276**: `board.js` created from app.js at c92a186, baseline 2107 to 3477, as one module (34 top-level statements): selection, `findSlot`, assign and fallback, the model tray with mouse and touch drag (`touchGhost`), single-slot rendering, the columns, the integration column, the teams strip, the view and chart-mode toggles, `renderBoard`, `renderPreview` and `renderAll`. Every moved body byte-identical; import, export and header-comment lines only. app.js 3,093 lines after Section 3 and 3,120 after the Escape exception, now **1,760**, still exporting every name it exported at c92a186. Commit **23d7d33** applies one cosmetic review note.
  - Setter substitution 2 made: `applyChartMode` (now in board.js) calls `setChartMode(...)`; app.js gained that setter and keeps `chartMode` with `chartInstance` and the chart mounting. The allowlist now holds exactly three substitutions (`initHeaderFields`, `renderTray`, `applyChartMode`) and two additions (`setCountdownNodeRefs`, `setChartMode`).
  - Section 3's temporary export retired as required: `warnings.js` imports `findSlot` and `renderAll` from `./board.js`, app.js no longer exports `renderAll`, and `APP_JS_TEMPORARY_SPLIT_EXPORTS` is empty.
  - **Deviation, and the one judgment call of this section:** app.js now permanently exports three names that are not among the baseline 46, `chartInstance`, `chartMode` and `setChartMode`, because board.js reads the two lets and writes through the setter and an ES module cannot read an unexported binding. The Interfaces contract table already asks app.js for exactly these three; the S4 envelope's shorter "exactly the 46 baseline names" did not account for that row, and the plan outranks the envelope. They are permanent, not temporary, so `tests/lane-planner-page.test.js` gained a separate `APP_JS_SPLIT_STRUCTURE_EXPORTS` list rather than leaving the temporary list non-empty. The export assertion is not weakened: still exact `deepEqual`, and the per-name `typeof` check got stronger, since `state`, `VIEW_KEY`, `chartInstance` and `chartMode` are now each asserted instead of skipped. **Section 5 adds `runViewInstance` and `syncPlanIdValidity` to that permanent list** for the same reason; the contract table names both.
  - Smaller deviations (details in `docs/runs/2026-09-22-lane-planner-split/lanes/S4.md`): ten app.js imports went dead with the move and were removed; five were already dead on main (`ROLES`, `catalogMod`, `poolStateFor`, `rulesMod`, `runtimeLabelForModelId`) and were deliberately left for Section 5 or 6, since clearing them is a "while we are here" fix; baseline line 3477 is the opening comment line of the Status polling header, so board.js stops one line earlier and app.js keeps that header whole; `warnings.js` importing board.js makes board.js and pool-badges.js evaluate earlier than on main, with no load-time effect either way.
  - Imports were taken from the moved code with comments excluded. `nonCoordinatorModels` is used only behind `...nonCoordinatorModels()` in `renderSlot`, the shape that cost Section 2 an afternoon, and was caught by normalising the spread before matching. `PRESETS` and `renderLanesPatch` appear in board.js only inside comments and are correctly not imported.
  - After: 503 of 503 lane-planner, 810 of 810 full suite (unchanged, as a pure move should be); `node --check` clean; checker with manifest OK (157 baseline statements, 159 current; app.js 37, teams 5, util 11, focus 8, api 18, state 13, layout 13, warnings 9, pool-badges 9, board 34) with exactly five expected notes; load effects match the fixture in mock and live; journeys 7 of 7 and screenshots 10 of 10 at 0 differing pixels, run before the commit as the envelope required; page files unchanged; `load-effects.json` and `baseline/fixed/` never re-recorded.
  - Hygiene Haiku 4.5 · low clean in all nine categories; review Sonnet 5 · high **PASS**, no blocking and no should-fix findings. The reviewer re-extracted the baseline range itself, traced every import in both directions, checked the load-time cycle by reading each module's top level, attacked the export-surface call specifically and found no cleaner alternative, and reran every command. Its one actionable note (the guard test's name) was applied before the merge. Setup line was accurate.
  - Merge commit and live checks: see the next entry.

- 2026-09-22T20:10Z: **Section 4 released.** Merge commit **bbc9068** on main, `--no-ff`, no conflicts (rollback before Section 5 merges: `git revert -m 1 bbc9068`). On main: `npm test` 810 of 810; checker with manifest OK, 157 baseline statements and 159 current with five expected notes. Live checks after the merge, no collector restart needed: `curl -sI` shows `Cache-Control: no-cache` on `/lane-planner/app.js`, `/lane-planner/board.js` and `/lane-planner/warnings.js`, and `/api/status` keeps `no-store`. Cold-load check against http://127.0.0.1:8990/lane-planner?mock=1: 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels. Not pushed from this chat (background-session rule: no pushes to main); Section 6 pushes. Section 5 next: envelope `docs/runs/2026-09-22-lane-planner-split/orders/S5-envelope.md`.

- 2026-09-22T20:40Z: **Section 5 landed** (Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S5`, branch `lane/2026-09-22-lane-planner-split/S5`). Gate checked before any edit: the Build log shows Section 4 landed with merge commit bbc9068, and main contains ebdf276. Branched from main at 030e0f6 with a clean `git status`; main did not move under this section, and it was re-checked again immediately before the merge.
  - Commit **3d8efc2**: `layouts-menu.js` created from app.js at c92a186 (10 top-level statements: `loadPreset`, `applySavedLayout`, `findModelByLabelOrId`, `parseReviewerSpec`, `stubParsePlanLanes`, `parsePlanLanes`, `isBoardNotEmpty`, `importedSetupFieldsFrom`, `loadPlanIntoBoard`, `toggleLayoutsMenu`) and `write-dialog.js` (2 statements: `firstUntitledLaneLabel` and the 590-line `initWriteDialog`). Every moved body byte-identical to the baseline; the only added lines are each module's header comment, its import lines and its trailing export list. app.js **1,760 lines to 387**, and 37 top-level statements to **25**, still exporting every name it exported at c92a186. **Every module the plan names now exists.**
  - **No setter substitution was needed**, as the plan predicted: it names exactly two and both were already made. `scripts/check-lane-planner-split.allow.json` ends this section byte-identical to Section 4's, holding three substitutions (`initHeaderFields`, `renderTray`, `applyChartMode`) and two additions (`setCountdownNodeRefs`, `setChartMode`).
  - **Two more permanent app.js exports**, as the Section 5 envelope predicted and the Interfaces contract table requires: layouts-menu.js reads `runViewInstance` (it calls `runViewInstance.setPath(...)` after computing the default run tree path) and calls `syncPlanIdValidity()` inside `applySavedLayout` and `loadPlanIntoBoard`. Both stay in app.js and an ES module cannot read an unexported binding, so both joined Section 4's permanent `APP_JS_SPLIT_STRUCTURE_EXPORTS`, which now holds five names. `APP_JS_TEMPORARY_SPLIT_EXPORTS` is still `[]`, `APP_JS_EXPORTS_AT_SPLIT_BASELINE` was not widened, the export assertion is still an exact `deepEqual`, and `runViewInstance` got its own non-function type entry.
  - Imports were taken from the moved code with comments excluded, by two independent passes. **The trap this time was `parsePlanLanes`**: generator.js exports one, but the baseline declared its own wrapper in the layouts-menu range, which shadowed the sibling and is what `initWriteDialog` calls, so write-dialog.js imports it from `./layouts-menu.js`. Importing the sibling would have compiled, passed `node --check` and changed behavior silently. `makeTeam` is exported by both catalog.js and teams.js; app.js imported it from teams.js at the baseline, so layouts-menu.js does too. No `...name()` spread appears in either block. Comment-only names correctly not imported: `layoutFromParsedPlan`, `toApiLayout`, `renderPreview`.
  - **The five dead imports Section 4 deliberately left are gone**, each re-checked against app.js's final body first: `ROLES`, `catalogMod`, `poolStateFor`, `rulesMod` and `runtimeLabelForModelId`. app.js no longer imports from catalog.js, rules.js or generator.js at all. Ten more imports the move killed went too, including three (`poolBadgeInfo`, `restartCountdownTick`, `promptDialog`) that survived only inside comments and one (`fetchJson`) that survived only as an object key.
  - Deviations (details in `docs/runs/2026-09-22-lane-planner-split/lanes/S5.md`): each block's three-line `// ---` section header travels with the code it describes, so layouts-menu.js runs from baseline 3522 and write-dialog.js from 4271, one line earlier than the manifest range at each end, the same boundary judgment Section 4 recorded as its deviation 3; no statement starts on those comment lines, so the placement check is unaffected. One test was rewritten, not weakened: the assertion that named a single fixed `import { promptDialog, confirmDialog, isDialogOpen } from './dialogs.js'` line now asserts each of the three names separately, because the split spread them across three modules; every other assertion in that test is unchanged.
  - After: 503 of 503 lane-planner, 810 of 810 full suite (both unchanged, as a pure move should be); `node --check` clean on 18 modules; checker with manifest OK (157 baseline statements, 159 current; app.js 25, teams 5, util 11, focus 8, api 18, state 13, layout 13, warnings 9, pool-badges 9, board 34, layouts-menu 10, write-dialog 2) with exactly the same five notes as Section 4; load effects match the fixture in mock and live; journeys 7 of 7 and screenshots 10 of 10 at 0 differing pixels, run before the commit as the envelope required; page files unchanged; `load-effects.json`, `baseline/fixed/` and the allowlist never touched.
  - Hygiene Haiku 4.5 · low clean in all nine categories; review Sonnet 5 · high **PASS**, no blocking and no should-fix findings against the code. The reviewer re-extracted both baseline ranges itself and confirmed the two module bodies byte-for-byte identical and exactly contiguous (749 plus 617 lines, no gap and no overlap), traced every import in both directions including the `parsePlanLanes` shadow, read the true top level of all six cycle members to confirm the load-order rule, attacked the two new permanent exports and found no cleaner alternative, and reran every command. Its four should-fix findings were all that this section's own documentation did not yet exist in git, which the record commit after the merge resolves. Setup line was accurate.
  - Merge commit and live checks: see the next entry.

- 2026-09-22T20:45Z: **Section 5 released.** Merge commit **c0a4ddd** on main, `--no-ff`, no conflicts (rollback before Section 6: `git revert -m 1 c0a4ddd`). On main: `npm test` 810 of 810; checker with manifest OK, 157 baseline statements and 159 current with five expected notes. Live checks after the merge, no collector restart needed: `curl -sI` shows `Cache-Control: no-cache` on `/lane-planner/app.js`, `/lane-planner/layouts-menu.js`, `/lane-planner/write-dialog.js` and `/lane-planner/board.js`, and `/api/status` keeps `no-store`. Cold-load check against http://127.0.0.1:8990/lane-planner?mock=1 with a fresh Chrome profile: 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels. `PRAGMA quick_check` ok. Not pushed from this chat (background-session rule: no pushes to main); Section 6 pushes. Section 6 next: envelope `docs/runs/2026-09-22-lane-planner-split/orders/S6-envelope.md`.
  - **Rollback points for the whole plan so far, newest first** (revert newest first down to and including the target section): Section 5 `c0a4ddd`, Section 4 `bbc9068`, Section 3 `5c0d95d` (merged on top of the approved Escape exception `81c24a2`), Section 2 `2d5f358`, Section 1 merged at `249fd25`'s successor. Known-good code baseline: `c92a186`.

- 2026-09-22T21:20Z: **Section 6 landed, and the plan is COMPLETE** (Claude, no worktree, single writer on main in the shared checkout `/Users/anthony/Projects/ai-usage-dashboard`). Gate checked before any edit: the Build log shows Section 5 landed with merge commit **c0a4ddd**, and `git log --oneline main` contains **3d8efc2**. `git status` was clean and no other writer was active.
  - **Writer note:** the plan's table and the S6 envelope give this section to Sonnet 5 · high. It ran on **Opus 5 · high**, the named fallback in the setup line. No other setup-line field changed.
  - **Every verification command rerun on main**, not merely since the last section: `node --test tests/lane-planner-*.test.js` **504 of 504**; `npm test` **811 of 811** (503 and 810 before this section's one added test, so no count dropped); `node --check` clean over **94 files** across collector, dashboard, scripts and tests, including all 18 lane-planner modules; the checker with the manifest **OK**, 157 baseline statements and 159 current with exactly the same five notes as Sections 4 and 5 (substitutions `initHeaderFields`, `renderTray`, `applyChartMode`; additions `setChartMode`, `setCountdownNodeRefs`), per module app.js 25, teams 5, util 11, focus 8, api 18, state 13, layout 13, warnings 9, pool-badges 9, board 34, layouts-menu 10, write-dialog 2; `sqlite3 data/usage.db 'PRAGMA quick_check;'` **ok**; the cold-load check against the live page `http://127.0.0.1:8990/lane-planner?mock=1` with a fresh Chrome profile, **7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels**. `git diff c92a186 -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css` is **empty across the whole plan**, not only since Section 5.
  - **Parity is byte-identical, not merely within threshold.** All ten PNGs and `journeys.json` produced by the compare run are byte-for-byte identical to `baseline/fixed/`, which was recorded on the untouched tree before any code moved. The plan allowed up to 0.1 percent of pixels to differ; 0 did.
  - **Real walkthrough on the live page**, desktop and 375 px phone width, with real key and pointer events, never clicking Save, Delete or Confirm. Exercised: all 18 modules loading over HTTP with 200 and `Cache-Control: no-cache`; tab order (58 focusable controls, DOM order, no `tabindex` overrides, every control carrying its `data-focus-key`) and five real Tab presses landing where expected; live provider values in the model tray (Fable 97 percent, the Claude models 80 percent, Luna 95 percent, matching the pools that hour); the Layouts menu opening, then a real Escape closing it, setting `aria-expanded="false"` and returning focus to `#layouts-menu-btn`, at both widths, which is the approved exception behaving live; tap-to-assign at both widths; a mouse drag onto an empty writer slot; the lane-title gate appearing and clearing; the write dialog opening and its **Preview** rendering the full plan markdown (`POST /api/lane-planner/preview` 200), then closing by its own close button with focus restored; the team chart in both planned and live mode (3 team nodes, 11 edges). No horizontal overflow at 375 px. Nothing was written to disk: no confirm request was ever made.
  - **The only console errors are one repeated 404**, `GET /api/lane-planner/run?path=/Users/anthony/Projects/docs/runs/2026-09-22-lane-planner`, the run view probing the default run tree path `computeDefaultRunTreePath()` derives from the plan id. That directory genuinely does not exist (this plan's record tree lives in the project, not in `~/Projects/docs/runs/`), so the 404 is the app working as designed. Every other request is 200.
  - **Coverage gap settled: a focused test was added**, the one code-adjacent change of this section and the only file touched outside documentation. `keepWarning` (warnings.js) had no unit test and no journey. Both of its call sites are click handlers, so the new test in `tests/lane-planner-page.test.js` drives the real one on a team card: it renders the teams strip for a team with no lanes, clicks **Keep anyway**, and asserts the pushed override's `slotUid`, `teamId`, `code`, `message` and ISO `keptAt`, then re-renders to assert the `(kept)` label replaces the button and a second click cannot duplicate the entry. It was **mutation checked**: deleting the `isOverridden` guard fails it, and replacing `teamId: teamId || null` with `teamId: null` fails it. Removing `keepWarning`'s own `renderAll()` does not fail it, because the board.js call site re-renders immediately afterwards; that is recorded rather than papered over. `warnings.js` was restored byte-identical after the mutation run. No production code changed.
  - **`baseline/live/` is closed, not deferred** (Anthony's decision, 2026-09-22, asked with the side-by-side). Section 1's deviation 3 wanted a live-mode set captured on the untouched tree; the code has since moved, so capturing it now could not serve as pre-split evidence, and the mock set already proved parity at 0 differing pixels. Dropped deliberately.
  - **Pre-existing, observed not changed:** the note carried from Section 3, that a modal prompt opened over the Layouts menu does not close on a synthesized Escape, still reproduces on the unmodified baseline. See the correction below: it has the same cause.
  - **Correction to an earlier claim in this entry, made 2026-09-22 after Anthony asked for the Write dialog Escape to be fixed.** This entry first recorded "Escape does not close the Write plan dialog" as pre-existing behavior. That was wrong, and it was wrong because of how it was measured, not because of anything in the code. A control experiment settles it: a bare native `<dialog>` created in the page with no application code on it at all, opened with `showModal()`, **also** ignores the same synthesized Escape. The browser tooling's `Input.dispatchKeyEvent` does not reach the platform's dialog close path, so the earlier observation measured the tool, not the app. What the source actually says: the only `cancel` listeners in the whole page are the three in `dialogs.js`, on the prompt, confirm and alert dialogs that module builds itself, and each calls `preventDefault()` because it closes its own dialog. **Nothing registers a `cancel` listener on `#write-dialog`**, and no keydown handler that could see Escape while it is open calls `preventDefault()` (`trapTab` returns unless the key is Tab). By the HTML specification a modal `<dialog>` closes on Escape unless a `cancel` handler prevents it, so a real Escape closes the Write plan dialog. No code change was made, because none is needed. Pending one real keypress by Anthony to confirm, since no tool available here can deliver a trusted Escape to a browser.
  - **Documentation:** the shipped module map (each of the twelve modules with its real import and export lists, read from the files on main rather than the plan's pre-split estimates, plus the load-order rule and the five permanent app.js exports with the reason for each) added to `docs/HANDOFF.md`, summarised in `README.md`. `AGENTS.md` updated: the plan is complete, the freeze on `dashboard/lane-planner/*.js` is lifted, and the checker is named as the cheap guard for future changes.
  - **Backed up:** `gh repo view` confirms `lovelaceaml-hub/ai-usage-dashboard` is **private**; main pushed, the 11 commits Sections 1 to 5 deliberately left unpushed plus this section's. Worktrees and lane branches removed after the push, all five confirmed fully merged into main and clean first.
  - Record: `docs/runs/2026-09-22-lane-planner-split/lanes/S6.md`.

### Rollback points for the whole plan, newest first

Revert newest first, down to and including the section you want gone. Later sections
import earlier modules, so reverting an older section alone would leave broken imports.
After any revert, rerun the cold-load check
(`journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url "http://127.0.0.1:8990/lane-planner?mock=1"`)
and `npm test`. Static files are served with `Cache-Control: no-cache` from Section 2 on,
so a revert takes effect on the next page load with no collector restart.

| Order | Section | What it moved | Revert with |
|---|---|---|---|
| 1st | Section 6 | Verify, document, back up (docs plus one added test; no module changed) | `git revert <its commits>` |
| 2nd | Section 5 | layouts-menu.js, write-dialog.js | `git revert -m 1 c0a4ddd` |
| 3rd | Section 4 | board.js | `git revert -m 1 bbc9068` |
| 4th | Section 3 | layout.js, warnings.js, pool-badges.js | `git revert -m 1 5c0d95d` |
| 5th | (exception) | Escape closes the Layouts menu, landed on main between Sections 2 and 3 | `git revert 81c24a2` |
| 6th | Section 2 | teams.js, util.js, focus.js, api.js, state.js, plus the safety net | `git revert -m 1 2d5f358` |
| 7th | Section 1 | Safety net only, no code motion | merged at `249fd25`'s successor |

Known-good code baseline: **`c92a186`**. Section 1's merge is also known good, because its
`dashboard/` is identical to `c92a186`.
