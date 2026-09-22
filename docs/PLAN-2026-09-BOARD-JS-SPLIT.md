# Lane Planner board.js split (September 2026)

Plan id: 2026-09-22-board-js-split. Status: **approved 2026-09-22, Steps mode, not started.** Anthony chose Steps (one section per fresh chat) and **"Opus writes again"**. Lane 0 (plan critic) runs first.

**Goal line (Anthony, 2026-09-22):** file the `board.js` split as its own plan. `dashboard/lane-planner/board.js` is 1,400 lines, the largest file left in the Lane Planner after the app.js split, and the only one still mixing several jobs. Break it into focused modules **with no change to what the page looks like or does**.

Origin: the app.js split (`docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md`, complete 2026-09-22) deliberately kept selection, the tray, slot rendering and board rendering together as one `board.js`, because Lane 0 finding 8 showed those four ranges call each other in both directions and a pure-motion pass could not safely separate them without a plan of its own. This is that plan.

## What is already built (why this plan is small)

Every piece of safety tooling this plan needs already exists and is proven, so there is no
safety-net section:

- `scripts/check-lane-planner-split.mjs` with `--manifest`: proves every one of the 157 baseline top-level statements of `app.js` at `c92a186` still exists exactly once, unchanged apart from the allowlist, and sits in its assigned module. **Splitting board.js needs no tooling change at all**: the manifest's `board.js` range is replaced by one range list per new module, and the checker does the rest.
- `docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs`: seven scripted journeys and ten screenshots under a frozen clock, `--compare` against `baseline/fixed/`. That baseline was recorded on the untouched tree before any code moved and the live page is byte-identical to it today, so it remains the parity authority for this plan too.
- The load-effects test and `tests/fixtures/lane-planner-split/load-effects.json`.
- The test-only resolve hook `tests/helpers/lane-planner-fresh-graph.mjs`, which gives each `freshApp()` a complete fresh copy of every split module. **New modules must be added to its manifest list**, which is the one piece of test plumbing this plan touches.
- The export-surface tests (`APP_JS_EXPORTS_AT_SPLIT_BASELINE`, `APP_JS_SPLIT_STRUCTURE_EXPORTS`, `APP_JS_TEMPORARY_SPLIT_EXPORTS`), the no-dash test and the `node --check` test over every lane-planner module.

## Fixed decisions

1. **Pure code motion.** Every function keeps its name, parameters and body. The only allowed body edits are import and export lines. No renames, no "while we are here" fixes, no formatting sweeps. Any setter substitution needed for a module-level `let` follows the app.js split's pattern and goes in `scripts/check-lane-planner-split.allow.json` in the section that makes it.
2. **The page's look and behavior are the authority.** `index.html`, `style.css` and `team-chart.css` do not change. Parity is the existing `baseline/fixed/` set: seven journeys and ten screenshots, and the bar is the one the app.js split actually met, **0 differing pixels**, not the 0.1 percent threshold.
3. **`app.js` keeps its exact export surface**: the 46 baseline names plus the five permanent structural ones. Re-exports move to whichever new module owns the name. `index.html` and existing tests need no import changes.
4. **Never re-record** `tests/fixtures/lane-planner-split/load-effects.json` or `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/`. If a section believes one must change, it stops and asks.
5. Merging to main is the release, as before: the collector serves `dashboard/` straight from the repository, and static files carry `Cache-Control: no-cache`, so a merge or revert takes effect on the next page load with no restart.
6. **Boundary rule, stated up front rather than discovered.** A declaration's preceding `// ---` section header or JSDoc block travels with the declaration it describes. The app.js split recorded this as a deviation twice (Sections 4 and 5); here it is a rule. No top-level statement starts on a comment line, so the checker's placement test is unaffected.

## Interfaces

Facts below were read from `board.js` on main and from `app.js` at the baseline `c92a186`
with the same statement splitter the checker uses, not estimated. `board.js` holds **34
top-level declarations**; the manifest currently assigns baseline range `[2107, 3477]` to it.

### Target modules

All in `dashboard/lane-planner/`. Each module is named by the declarations it owns, with
each declaration's **baseline start line** (which is exactly what the manifest keys on).

| New module | Declarations (baseline start line) | Approx. baseline lines |
|---|---|---|
| `selection.js` | clearSelection 2111, selectCard 2118, selectSlot 2129 | 33 |
| `assign.js` | findSlot 2140, defaultFallbackFor 2163, assignToSlot 2171 | 98 |
| `tray.js` | renderTray 2238, TOUCH_DRAG_THRESHOLD_PX 2309, touchGhost 2310, startTouchDrag 2311, wireDropTarget 2400 | 197 |
| `slot.js` | renderReadOnlyCompletionReviewerBlock 2435, renderReviewerBlock 2452, ownedPathsDisabledFor 2511, writeStatusFor 2532, renderSlot 2550, laneIdForSlot 2799, removeLastRemovableSlot 2809 | 396 |
| `columns.js` | renderColumn 2831, renderIntegrationColumn 2866 | 113 |
| `teams-strip.js` | renderTeamsStrip 2944, addTeam 3201, deleteTeam 3229 | 317 |
| `view.js` | handleChartLayoutChange 3261, VIEW_KEY 3286, applyView 3288, applyChartMode 3335, initChartMode 3347, initView 3353 | 111 |
| `preview.js` | planPathFor 3417, runTreePathFor 3424, renderPreview 3428 | 43 |
| `board.js` keeps | renderBoard 3372, renderAll 3460 | 63 |

`board.js` ends at roughly **85 lines** with its header and imports, down from 1,400. Every
range stays contiguous so each section's diff is reviewable.

### The dependency shape, and why it is safe

`renderAll` is the hub: almost every event handler calls it, and it calls the four
renderers. That single fact is what made `board.js` inseparable as pure motion, and it is
the thing this plan has to handle rather than pretend away.

`renderAll`'s real body calls exactly `renderTray`, `renderBoard`, `renderTeamsStrip` and
`renderPreview` (plus the imported `checkLayout`, `toApiLayout` and `chartInstance`).

After the split:

- **Below the cycle, acyclic:** `assign.js` (its `assignToSlot` calls only `findSlot` and `defaultFallbackFor`, both internal) and `preview.js` (`renderPreview` calls only `planPathFor` and `runTreePathFor`, both internal). Splitting `preview.js` out is a real gain, not cosmetic: four cycle members call `renderPreview`, and moving it below the cycle removes all four of those edges.
- **One allowed cycle**, the same shape the app.js split already governs: `{board, selection, tray, slot, columns, teams-strip, view}`. Inside it no module may read or call another member's binding **while it loads**, only inside functions. Every one of these declarations is a function or a simple `const`/`let`, so this holds at the baseline and the load-effects test enforces it.
- The wider cycle from the app.js split, `{app, board, warnings, layout, layouts-menu, write-dialog}`, still holds; these seven modules join it rather than replacing it.

### No setter substitution is needed (verified, not assumed)

The app.js split needed two setters because two statements assigned a module-level `let`
that was moving to a different file. **This plan needs none.** `board.js` has exactly three
module-level bindings that are not functions, and each is only touched inside the module it
is going to:

- `touchGhost` (a `let`): every read and every assignment sits inside `startTouchDrag`, and both go to `tray.js`.
- `TOUCH_DRAG_THRESHOLD_PX` (a `const`): read only by `startTouchDrag`, same module.
- `VIEW_KEY` (a `const`): read only by `applyView` and `initView`, both going to `view.js`.

So `scripts/check-lane-planner-split.allow.json` must end this plan **byte-identical** to
how it starts, holding the same three substitutions and two additions. A section that finds
it needs a new allowlist entry has found something this plan did not predict and must stop
and ask rather than add one.

### Known placement judgments

Two helpers sit with their neighbors rather than with their only caller, because contiguous
ranges keep the diffs reviewable and neither move is behavior relevant:

- `laneIdForSlot` (2799) and `removeLastRemovableSlot` (2809) go to `slot.js`, though only `renderColumn` (columns.js) calls them. `columns.js` imports both.
- `ownedPathsDisabledFor` and `writeStatusFor` go to `slot.js`; both are on app.js's export surface and become re-exports from there.

A section that finds a better seam must say so and get a ruling before moving anything,
because changing the manifest mid-plan invalidates the section boundaries below.

### Export surface

`app.js` currently re-exports from board.js: `VIEW_KEY, addTeam, applyChartMode, applyView,
assignToSlot, defaultFallbackFor, deleteTeam, findSlot, handleChartLayoutChange, initView,
ownedPathsDisabledFor, removeLastRemovableSlot, renderTeamsStrip, writeStatusFor`, and
imports from it `addTeam, clearSelection, handleChartLayoutChange, initChartMode, initView,
renderAll, renderPreview`. Each of those lines moves to whichever new module owns the name.
The export-surface test must stay an exact `deepEqual` and `APP_JS_TEMPORARY_SPLIT_EXPORTS`
must be empty again at the end of every section.

`board.js` currently reads `chartInstance` and `chartMode` from app.js and calls
`setChartMode`. Those three names move with `applyChartMode` into `view.js`, so
`view.js` takes on that import and board.js drops it.

## Verification commands (every section, from its worktree)

```
node --test tests/lane-planner-*.test.js    # count never drops below 504
npm test                                    # count never drops below 811
for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done
node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json
node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url <worktree static server or live page>?mock=1
git diff c92a186 -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css   # must be empty
sqlite3 data/usage.db 'PRAGMA quick_check;'   # ok
```

The journeys are the gate that matters. The app.js split learned this twice: a missing
import passed every unit test and `node --check` and was caught only by the journeys,
because the unit tests never render slots, the tray or the board. **Run the journeys before
trusting a move, not after committing it.**

## Model, effort, agent and reviewer choices

| Role | Choice | Why |
|---|---|---|
| Plan author | Claude Opus 5 · high | Routing table: plan authoring |
| Plan critic (Lane 0) | Codex `gpt-5.6-sol` · high, read-only (fallback Sonnet 5 · high) | Plan-review gate: three or more sections |
| Writer, Sections 1 to 3 | **Claude lane, Opus 5 · high (Anthony's override, 2026-09-22: "Opus writes again")**. Routing-table default was the Codex lane via `codex-dispatch`, executor `gpt-5.6-luna` · high | Anthony re-applied the override he used for the app.js split, where it landed all six sections clean. Explicit choice, not re-litigated. If the Claude weekly runs out mid-plan the section spills to Sonnet 5 · high in the same worktree |
| Section reviews | Claude Sonnet 5 · high, read-only, after a Haiku 4.5 · low hygiene sweep | The writer never grades its own work |
| Completion review | Claude Sonnet 5 · high | Local internal tool: one landing round per the blast-radius rule; no Opus without a named reason |
| Visual parity | The coordinating Claude chat, with the in-app browser | Screenshots and the live walkthrough are coordinator glue |

Runner: **Steps** (Anthony's choice, 2026-09-22): sequential, one section per fresh chat.
Every section edits `board.js`, so there is one writer at a time and no independent lanes
besides Lane 0.

## Lanes and sections

### Lane 0: Plan critic
Setup: frontier · high · Lane: Codex `gpt-5.6-sol` · high, read-only · Agents: none · Review: none

Attack this plan before Section 1 starts. Specifically: are the nine module boundaries
right, is the cycle analysis correct, does `preview.js` really drop below the cycle, and is
any setter substitution needed that this plan has not named?

### Section 1: The acyclic leaves and selection
Setup: frontier · high · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high) · Agents: none · Review: controller Sonnet 5 · high · Hygiene: Haiku 4.5 · low
Worktree: own. Depends on: Lane 0.

Create `preview.js`, `assign.js` and `selection.js` (174 baseline lines, the two acyclic
modules plus the smallest cycle member). Update the manifest and the fresh-graph hook's
module list. This section is deliberately small: it proves the manifest and hook changes
work before any large body moves.

### Section 2: The tray and slot rendering
Setup: frontier · high · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high) · Agents: none · Review: controller Sonnet 5 · high · Hygiene: Haiku 4.5 · low
Worktree: own. Depends on: Section 1.

Create `tray.js` and `slot.js` (593 baseline lines, the largest section). `slot.js`'s
`renderSlot` is 249 lines on its own. Watch for the `...name()` spread shape that cost the
app.js split an afternoon: an identifier used only behind a spread is easy to miss when
computing imports.

### Section 3: Columns, the teams strip and the view toggles
Setup: frontier · high · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high) · Agents: none · Review: controller Sonnet 5 · high · Hygiene: Haiku 4.5 · low
Worktree: own. Depends on: Section 2.

Create `columns.js`, `teams-strip.js` and `view.js` (541 baseline lines). `view.js` takes
over the `chartInstance` / `chartMode` / `setChartMode` import from app.js. After this
section `board.js` holds only `renderBoard` and `renderAll`, and every module the plan
names exists.

### Section 4: Verify, document, back up
Setup: frontier · high · Lane: Claude Sonnet 5 · high (fallback Opus 5 · high) · Agents: none · Review: controller Sonnet 5 · high, completion review · Hygiene: Haiku 4.5 · low
Worktree: none, works on main in the shared checkout. Depends on: Sections 1 to 3.

Rerun every verification command on main; a real walkthrough at
`http://127.0.0.1:8990/lane-planner` on desktop and at 375 px, never clicking Save, Delete
or Confirm; live versus baseline shown to Anthony for acknowledgement; update the module
map in `docs/HANDOFF.md` and `README.md` to the nine new modules; update the AGENTS.md
active-plan line; confirm the remote is private and push; remove the worktrees and lane
branches; write the ledger rows.

## Release, rollback and caching

Same as the app.js split. Each section records its merge commit in the Build log when it
merges. Before the next section merges, `git revert -m 1 <that merge commit>` alone. After
later sections have merged, revert newest first down to and including the target section,
because later sections import earlier modules. After any merge or rollback, run the
cold-load check and `npm test`. Known-good point for this plan: **`ad9683e`**, main at the
completion of the app.js split.

## Text rule

Files carry no em dash or en dash characters (the existing page test enforces this).

## Build log

- 2026-09-22: Plan drafted by Claude (Opus 5 · high) in the app.js split's Section 6 chat, at Anthony's request ("file the board.js split as its own plan"). Module boundaries, the 34 declarations, their baseline start lines and the call graph were read from `board.js` on main and `app.js` at `c92a186`, not estimated. All 34 declarations are assigned to exactly one of nine modules, checked for duplicates and gaps.
- 2026-09-22: **Anthony approved it and chose Steps and "Opus writes again."** Lane change recorded before any section starts: Sections 1 to 3 move from the Codex lane (Luna) to the Claude lane with Opus 5 · high as writer, an explicit override of the routing row and not re-litigated. Section reviews stay Sonnet 5 · high read-only after a Haiku 4.5 · low hygiene sweep; Section 4 stays Sonnet 5 · high with Opus 5 · high as its fallback. **Lane 0 (plan critic) runs first**, before Section 1, per this plan's own gate. Not started.
