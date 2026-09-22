# Lane Planner app.js split (September 2026)

Plan id: 2026-09-22-lane-planner-split. Status: approved 2026-09-22, Steps mode, starting with Section 1.

**Goal line (Anthony, 2026-09-22):** "Split the Lane Planner": break `dashboard/lane-planner/app.js` (5,086 lines, the largest file in his tools) into focused modules so agents can change the Lane Planner safely and cheaply, with **no change to what the page looks like or does**.

Origin: efficiency sweep 2026-09-22, Lane 8 finding R-lane-planner (`/Users/anthony/Projects/docs/runs/2026-09-22-efficiency-sweep/research/L8-refactor-tools.md`).

## Fixed decisions

1. Pure code motion. Every function keeps its name, parameters and body. The only allowed body edits are (a) import and export lines, and (b) replacing a direct assignment to another module's `let` with a call to that module's setter (see Interfaces). No renames, no "while we are here" fixes, no formatting sweeps.
2. The page's look and behavior are the authority. `index.html`, `style.css` and `team-chart.css` do not change. The live page at http://127.0.0.1:8990/lane-planner must look and act the same before and after, on desktop and at phone width.
3. `app.js` stays the page's only entry script and keeps exporting every name it exports today (re-exports are fine), so `index.html` and the existing tests need no import changes.
4. The collector serves `dashboard/` straight from `/Users/anthony/Projects/ai-usage-dashboard`, so **merging to main is the release**. Each section works in its own worktree and merges only after its checks pass. Rollback is `git revert` of that merge; static files take effect on the next page load, no restart.
5. Tests first: source-text assertions that name `app.js` are moved onto the whole module set before any code moves, without weakening what they check.

## Interfaces (settled, every section follows them)

- Target modules, all in `/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/` (line ranges refer to app.js at the baseline commit below):
  - `util.js`: small helpers (lines 234 to 362).
  - `focus.js`: focus preservation, API error banner, copy helper (363 to 580).
  - `api.js`: in-page mock and `apiFetch`, `fetchJson`, `runViewFetchJson` (581 to 1063).
  - `state.js`: `state`, the slot sequence counter, `makeSlot`, model helpers, `runtimeLabelForModelId`, initial state (1064 to 1203).
  - `layout.js`: `TEAM_DEFAULTS`, team helpers and plan-team parsing (23 to 160) plus layout assembly (1204 to 1831).
  - `warnings.js`: warnings and override translation (1832 to 2002).
  - `pool-badges.js`: pool badges and countdowns (2003 to 2106).
  - `assign.js`: selection, find, assign, fallback (2107 to 2233).
  - `tray.js`: model tray and touch drag (2234 to 2394).
  - `slot.js`: single-slot rendering (2395 to 2794).
  - `board.js`: board rendering including `render()` (2795 to 3477).
  - `layouts-menu.js`: layouts menu (3523 to 4271).
  - `write-dialog.js`: lane title gate and write dialog (4272 to 4888).
  - `app.js` keeps: imports, run-view and chart mounting with their top-level dynamic imports (162 to 233), status polling and theme toggle (3478 to 3522), global keyboard and plan title fields (4889 to 4953), `boot()` (4954 to 5064), and the export block.
- Shared state: a module-level `let` lives in the module that owns its section. Other modules read it through the ES live binding (`import { state } from './state.js'`). A module that must assign another module's `let` calls a setter the owner exports (`setState(next)`, and one small function for the slot counter). Today `state` is assigned in one place (app.js line 1118), so this is a handful of call sites.
- Import cycles between modules are allowed only for calls made at run time. No new module calls an imported function at top level; only `boot()` in app.js starts work. The existing top-level `await import('./run-view.js')` and team-chart loading in app.js stay exactly as they are.
- Files carry no em dash or en dash characters (the existing page test enforces this).

## Verification commands (every section, run from its worktree)

```
node --test tests/lane-planner-*.test.js        # all pass; count never drops below the Section 1 count
npm test                                        # all pass; count never drops below the baseline
for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done
node scripts/check-lane-planner-split.mjs c92a186   # from Section 2 on: every baseline top-level function exists exactly once, body identical after normalization, except listed setter substitutions
git diff --stat main -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css   # must be empty
```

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

### Section 2: Move the helpers, focus handling, mock API and state
Setup: frontier · high (fallback: balanced · high) · Lane: Claude (Opus 5 writes, Anthony's override 2026-09-22) · Review: controller
  Claude: Opus 5 · high (fallback: Sonnet 5 · high)
  Codex: gpt-5.6-sol · high, executor gpt-5.6-luna · high (fallback: gpt-5.6-terra · high)
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S2
Depends on: Section 1 merged
Agents: none
Reviewers: controller=Claude Sonnet 5 · high; independent=none
Hygiene: Haiku 4.5 · low sweep before review

Create `util.js`, `focus.js`, `api.js` and `state.js` from the line ranges in Interfaces; add `setState` and the slot counter function; app.js imports them and re-exports every name it exported before. Acceptance: all verification commands pass; the checker reports only allowlisted setter substitutions; app.js shrinks by roughly 1,050 lines. Undo: git revert.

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

Create `layout.js`, `warnings.js` and `pool-badges.js`. The countdown timer variables move with `pool-badges.js`. Acceptance: all verification commands pass; checker clean; app.js shrinks by roughly 900 more lines. Undo: git revert.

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

Create `assign.js`, `tray.js`, `slot.js` and `board.js` (with `render()`). `touchGhost` moves with `tray.js`. Rendering code is where a careless move shows, so the coordinator repeats the ten screenshots after this section and compares them with the baseline before merging. Acceptance: all verification commands pass; checker clean; screenshots match the baseline; app.js shrinks by roughly 1,370 more lines. Undo: git revert.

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

Create `layouts-menu.js` and `write-dialog.js`. What remains in app.js is imports, run-view and chart mounting, status polling, theme, global keyboard, plan title fields, `boot()` and the export block. Acceptance: all verification commands pass; checker clean; app.js is under 700 lines. Undo: git revert.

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

Real walkthrough on desktop and at phone width (AGENTS.md verification list), side-by-side screenshots against the baseline shown to Anthony, a module map added to `docs/HANDOFF.md` and `README.md`, AGENTS.md active-plan line updated, private remote visibility confirmed and main pushed, worktrees and lane branches removed, ledger rows written. Acceptance: all verification commands pass on main; Anthony has seen the side-by-side; `git status` clean; remote at the same commit.

## Build log

- 2026-09-22: Plan drafted by Claude (Opus 5) in the efficiency sweep chat after Anthony chose "Split the Lane Planner". Provisional completion-review baseline: `/Users/anthony/Projects/ai-usage-dashboard` at `c92a186` (main, clean, level with origin); `node --test tests/lane-planner-*.test.js` 470 of 470, `npm test` 776 of 776. Section 1 confirms or re-records this immediately before its first edit. Not started.
- 2026-09-22T12:00Z: Anthony chose **Steps** and "Right now, Opus writes". Lane change recorded before any section starts: Sections 1 to 5 move from the Codex lane (Luna) to the Claude lane with Opus 5 · high as writer (explicit override of the routing row, not re-litigated). Section reviews: Sonnet 5 · high read-only (Terra is the row for Claude-written diffs; Codex primary 90 percent, so its alternate). Lane 0 critic unchanged. Section 1 chat started by the planning chat per lane-handoff.
- 2026-09-22T12:55Z: **Section 1 landed** (Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S1`, branch `lane/2026-09-22-lane-planner-split/S1`). Baseline re-confirmed before the first edit: 470 of 470 and 776 of 776 at 249fd25 (dashboard/ identical to c92a186). Shipped: page-test source-text assertions read app.js plus every split module (six pre-existing siblings excluded, see deviation 1); `node --check` and no-dash tests over every lane-planner `.js` file; a test locking app.js's 46 exports at c92a186; `scripts/check-lane-planner-split.mjs` with an empty allowlist and 13 behavior tests; ten mock-mode baseline screenshots plus a repeatable capture script (`docs/runs/2026-09-22-lane-planner-split/baseline/`). After: 486 of 486 lane-planner, 792 of 792 full suite, checker OK on c92a186 (157 top-level statements), no page file changed. Hygiene Haiku 4.5 · low clean; review Sonnet 5 · high PASS with one should-fix corrected (checker now fails any assignment to a `let` owned by another module). Setup line was accurate. Record: `docs/runs/2026-09-22-lane-planner-split/lanes/S1.md`.
  - Deviation 1: "all dashboard/lane-planner/*.js" was read as app.js plus new split modules; the literal reading would weaken positive assertions and break two negative ones (L0 finding 1).
  - Deviation 2: the checker covers every top-level statement (lets, the initial `state = {...}`, the keydown listener, `boot();`), keeps literal whitespace exact, and fails unlisted additions and foreign `let` assignments (L0 findings 5, 6; review finding 2).
  - Deviation 3: screenshots are `?mock=1` from a temporary static server over the same files, because the live collector at 127.0.0.1:8990 froze for 30+ minutes during the section (its main loop stuck in a Claude transcript stat loop; filed as a separate task, not this plan's scope). Live set still to be captured into `baseline/live/` with the same script. Parity comparisons in Sections 4 and 6 should use the mock set and ignore countdown numbers.
  - Lane 0 (gpt-5.6-sol · high, read-only) landed: `docs/runs/2026-09-22-lane-planner-split/research/L0-critique.md`. Resolved in Section 1: findings 1, 5, 6, 9, and part of 10 (mock-mode screenshots). **Open, must be settled in the plan before Section 2 starts:** finding 2 (`countdownNodeRefs` and `chartMode` are assigned outside their future owners; add setters and allowlist entries), finding 3 (state.js would call layout.js's `makeTeam()` at load time; the suggested fix is an acyclic `teams.js` for lines 23 to 160), finding 4 (the tests' `?t=` cache-busting re-runs only app.js, so split modules keep state between "fresh" imports; pick a reset or per-test module-graph design), finding 7 (the "only boot() starts work" rule is inaccurate; list the load-time effects), finding 8 (per-module contract table; consider keeping assign, tray, slot and board together), finding 10 rest (exact line-count gates, scripted journeys), finding 11 (rollback order after later merges, static cache policy). Note 12 (parser scope) is rejected: the checker has no dependency and its self-test proves it reads every current lane-planner file completely.

