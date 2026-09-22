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
module's range is contiguous except `board.js`'s own, which is two ranges because
`preview.js` sits between `renderBoard` and `renderAll` (Lane 0 finding 5).

These are the exact baseline ranges each section writes into the manifest. They were
re-derived from `board.js`'s real declaration offsets, so a section copies them rather than
recomputing them:

| Module | Baseline range | Lines |
|---|---|---|
| `selection.js` | `[2107, 2139]` | 33 |
| `assign.js` | `[2140, 2237]` | 98 |
| `tray.js` | `[2238, 2434]` | 197 |
| `slot.js` | `[2435, 2830]` | 396 |
| `columns.js` | `[2831, 2943]` | 113 |
| `teams-strip.js` | `[2944, 3260]` | 317 |
| `view.js` | `[3261, 3371]` | 111 |
| `preview.js` | `[3417, 3459]` | 43 |
| `board.js` | `[3372, 3416]`, `[3460, 3477]` | 63 |

### The dependency shape, and why it is safe

`renderAll` is the hub: almost every event handler calls it, and it calls the four
renderers. That single fact is what made `board.js` inseparable as pure motion, and it is
the thing this plan has to handle rather than pretend away.

`renderAll`'s real body calls exactly `renderTray`, `renderBoard`, `renderTeamsStrip` and
`renderPreview` (plus the imported `checkLayout`, `toApiLayout` and `chartInstance`).

After the split:

- **Below the cycle, acyclic: `assign.js` only.** `assignToSlot` calls `findSlot` and `defaultFallbackFor` internally, plus `defaultEffortFor`, `modelById` and `announce` from `state.js` and `util.js`. None of `state.js`, `util.js` or `catalog.js` imports back into the cycle, so `assign.js` really does sit below it. Do not read "internal" as "no imports": see the import table below.
- **One allowed cycle, eight modules:** `{board, selection, tray, slot, columns, teams-strip, view, preview}`. Inside it no module may read or call another member's binding **while it loads**, only inside functions. Every one of these declarations is a function or a simple `const`/`let`, so this holds at the baseline and the load-effects test enforces it.
- **`preview.js` is a cycle member, corrected by Lane 0.** An earlier draft of this plan claimed it fell below the cycle. It does not: `renderPreview` calls `buildLayout` and `toApiLayout` from `layout.js`, `layout.js` imports `warnings.js`, `warnings.js` imports `board.js`, and `board.js`'s `renderAll` calls `renderPreview` back. So the four calling edges from `renderSlot`, `renderIntegrationColumn`, `renderTeamsStrip` and `renderAll` are **not** removed by the split. `preview.js` is still worth extracting, because it takes 43 lines out of `board.js` and isolates the generator-facing code, but that is the whole of the gain. This is not a page-load risk: `renderPreview` touches `layout.js` only inside the function body.
- The wider cycle from the app.js split, `{app, board, warnings, layout, layouts-menu, write-dialog}`, still holds; these modules join it rather than replacing it.

### Per-module imports (Lane 0 finding 4, derived mechanically)

Every external name each module must import, matched against each declaration's real body.
The two entries most likely to be missed are the ones the app.js split was bitten by, because
they appear only inside a `...spread()`: `nonCoordinatorModels` and `el` at `board.js:644`
(going to `slot.js`), and `MODELS` and `el` at `board.js:926, 990, 1045` (going to
`teams-strip.js`).

| Module | External names it must import |
|---|---|
| `selection.js` | `state` |
| `assign.js` | `DEFAULTS`, `announce`, `defaultEffortFor`, `modelById`, `state` |
| `tray.js` | `MODELS`, `currentFocusKey`, `el`, `modelById`, `poolBadgeInfo`, `restoreFocus`, `setCountdownNodeRefs`, `state` |
| `slot.js` | `confirmDialog`, `defaultEffortFor`, `defaultTeamId`, `el`, `modelById`, `nonCoordinatorModels`, `renderWarningBadges`, `restoreFocus`, `slotRegistry`, `state` |
| `columns.js` | `coordinatorModels`, `defaultIntegrationTeamId`, `el`, `makeSlot`, `modelById`, `renderWarningBadges`, `state` |
| `teams-strip.js` | `MODELS`, `TEAM_DEFAULTS`, `currentFocusKey`, `defaultEffortFor`, `el`, `isOverridden`, `keepWarning`, `makeTeam`, `modelById`, `restoreFocus`, `state` |
| `view.js` | `buildLayout`, `chartInstance`, `chartMode`, `makeTeam`, `setChartMode`, `state`, `toApiLayout` |
| `preview.js` | `buildLayout`, `generatorMod`, `state`, `toApiLayout` |
| `board.js` keeps | `announce`, `buildLayout`, `chartInstance`, `checkLayout`, `currentFocusKey`, `isOverridden`, `renderWarningBadges`, `restartCountdownTick`, `restoreFocus`, `stableSlotUidForWireSlotId`, `state`, `toApiLayout` |

Cross-module imports sit on top of these. The table below was derived from the baseline
bodies with comments stripped, after Section 1 found that the earlier prose version was
incomplete. **`view.js` needs `findSlot` from `assign.js`**, because `handleChartLayoutChange`
calls it; the earlier version missed this, and it would have passed `node --check` and every
unit test and failed only on a chart layout change.

| Module | Cross-module imports |
|---|---|
| `selection.js` | `assignToSlot` from `assign.js`; `renderAll` from `board.js`; `renderTray` from `tray.js` |
| `assign.js` | none. This is what makes it the acyclic leaf. |
| `tray.js` | `assignToSlot` from `assign.js`; `renderAll` from `board.js`; `clearSelection`, `selectCard` from `selection.js` |
| `slot.js` | `renderAll` from `board.js`; `renderPreview` from `preview.js`; `clearSelection`, `selectSlot` from `selection.js`; `wireDropTarget` from `tray.js` |
| `columns.js` | `renderAll` from `board.js`; `renderPreview` from `preview.js`; `laneIdForSlot`, `removeLastRemovableSlot`, `renderReadOnlyCompletionReviewerBlock`, `renderReviewerBlock`, `renderSlot` from `slot.js` |
| `teams-strip.js` | `renderAll` from `board.js`; `renderPreview` from `preview.js` |
| `view.js` | **`findSlot` from `assign.js`**; `renderAll` from `board.js` |
| `preview.js` | none |
| `board.js` keeps | `renderColumn`, `renderIntegrationColumn` from `columns.js`; `renderPreview` from `preview.js`; `renderTeamsStrip` from `teams-strip.js`; `renderTray` from `tray.js` |

One more consequence, landed in Section 1: `board.js` now **exports** `renderTray`, which it did
not before, because `selection.js`'s `selectCard` calls it. `renderTray` does not appear in
`app.js`, so the export surface is untouched.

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
`setChartMode`. `view.js` takes on all three with `applyChartMode`. **`board.js` keeps
`chartInstance`** (Lane 0 finding 2): `renderAll` still reads it, so board.js ends with
`import { chartInstance } from './app.js';` and drops only `chartMode` and `setChartMode`.
Deleting the whole import would pass `node --check` and all 504 tests and fail only in the
journeys, which is exactly how the app.js split was bitten.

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

Create `preview.js`, `assign.js` and `selection.js` (174 baseline lines: `assign.js` below
the cycle, `preview.js` and `selection.js` inside it). This section is deliberately small: it
proves the manifest change works before any large body moves. Three Lane 0 corrections apply
here:

- **Manifest, per section only** (finding 6). Add exactly these three modules and carve their
  ranges out of `board.js`'s entry in the same edit. Naming a module the section does not
  create makes the checker demand its statements in `app.js`, where they are not, and the
  checker fails.
- **The fresh-graph hook needs no edit** (finding 7). `tests/helpers/lane-planner-fresh-graph.mjs`
  derives `SPLIT_MODULES` from the manifest, so updating the manifest updates it. There is no
  hand-maintained list; do not add one.
- **Repair `warnings.js`** (finding 8). `warnings.js:13` is
  `import { findSlot, renderAll } from './board.js';` and `findSlot` moves to `assign.js` in
  this section. Split that import across the two modules rather than re-exporting `findSlot`
  from `board.js`: it keeps `APP_JS_TEMPORARY_SPLIT_EXPORTS` empty and adds no re-export. Apply
  the same treatment to `app.js:23` and `app.js:36` per Export surface above.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/board.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/preview.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/assign.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/selection.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/warnings.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.manifest.json
```

### Section 2: The tray and slot rendering
Setup: frontier · high · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high) · Agents: none · Review: controller Sonnet 5 · high · Hygiene: Haiku 4.5 · low
Worktree: own. Depends on: Section 1.

Create `tray.js` and `slot.js` (593 baseline lines, the largest section). `slot.js`'s
`renderSlot` is 249 lines on its own. Watch for the `...name()` spread shape that cost the
app.js split an afternoon: an identifier used only behind a spread is easy to miss when
computing imports. The two at risk here are named in the import table above
(`nonCoordinatorModels` and `el` at `board.js:644`, and `MODELS` and `el` in
`renderTeamsStrip`). Add only `tray.js` and `slot.js` to the manifest in this section.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/board.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/tray.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/slot.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.manifest.json
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-split-checker.test.js
```

### Section 3: Columns, the teams strip and the view toggles
Setup: frontier · high · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high) · Agents: none · Review: controller Sonnet 5 · high · Hygiene: Haiku 4.5 · low
Worktree: own. Depends on: Section 2.

Create `columns.js`, `teams-strip.js` and `view.js` (541 baseline lines). `view.js` takes
over `chartInstance`, `chartMode` and `setChartMode` from app.js, but **`board.js` keeps
its own `chartInstance` import** because `renderAll` still reads it (Lane 0 finding 2). Add
only these three modules to the manifest, and finish `board.js`'s entry as the two ranges
`[3372, 3416]` and `[3460, 3477]`. After this section `board.js` holds only `renderBoard` and
`renderAll`, and every module the plan names exists.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/board.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/columns.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/teams-strip.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/view.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.manifest.json
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-split-checker.test.js
```

### Section 4: Verify, document, back up
Setup: frontier · high · Lane: Claude Sonnet 5 · high (fallback Opus 5 · high) · Agents: none · Review: controller Sonnet 5 · high, completion review · Hygiene: Haiku 4.5 · low
Worktree: none, works on main in the shared checkout. Depends on: Sections 1 to 3.

Rerun every verification command on main; a real walkthrough at
`http://127.0.0.1:8990/lane-planner` on desktop and at 375 px, never clicking Save, Delete
or Confirm; live versus baseline shown to Anthony for acknowledgement; update the module
map in `docs/HANDOFF.md` and `README.md` to the nine new modules; update the AGENTS.md
active-plan line; confirm the remote is private and push; remove the worktrees and lane
branches; write the ledger rows.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/docs/HANDOFF.md
/Users/anthony/Projects/ai-usage-dashboard/README.md
/Users/anthony/Projects/ai-usage-dashboard/AGENTS.md
/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md
```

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
- 2026-09-22: **Lane 0 runtime changed before work resumed, on Anthony's instruction: "use Opus instead of Sol."** Lane 0 was declared Codex `gpt-5.6-sol` · high, read-only, in both this plan and `docs/runs/2026-09-22-board-js-split/orders/L0-envelope.md`. Sol was probed (available, Codex primary 95 percent), dispatched read-only, and stopped mid-run when Anthony changed the lane; it wrote nothing (working tree verified clean). The critique was then produced by Claude Opus 5 · high, read-only, in the coordinator session. Recorded here before Section 1 starts, per the runtime-change rule.
- 2026-09-22: **Lane 0 complete.** Critique at `docs/runs/2026-09-22-board-js-split/research/L0-critique.md`. Verdict: safe with revisions. Ten findings, two blocking, both wrong statements of fact rather than boundary problems: (1) `preview.js` does not fall below the cycle, because `renderPreview` calls `buildLayout`/`toApiLayout` from `layout.js`, and `layout.js` imports `warnings.js`, which imports `board.js`; the cycle is eight modules, not seven, and the claimed removal of four edges does not happen. (2) "board.js drops it" is wrong: `renderAll` still reads `chartInstance`, so `board.js` keeps that `app.js` import while `chartMode` and `setChartMode` leave with `applyChartMode`. **The nine module boundaries and the three section boundaries both stand.** Confirmed correct: the no-setter claim in full (`touchGhost`, `TOUCH_DRAG_THRESHOLD_PX`, `VIEW_KEY` each touched only inside their destination module, so the allowlist stays byte-identical), both placement judgments (`laneIdForSlot` and `removeLastRemovableSlot` keep to `slot.js`), the line arithmetic for all nine modules, the 504-test floor, and the checker green at `c92a186`.
- 2026-09-22: **Lane 0's findings applied to this plan, before Section 1 starts.** Blocking findings 1 and 2 corrected in "The dependency shape" and "Export surface": the allowed cycle is now stated as eight modules including `preview.js`, `preview.js`'s justification is restated honestly as 43 lines out of `board.js` rather than leaving the cycle, and `board.js` is recorded as keeping its `chartInstance` import. Non-blocking findings folded in: the `assign.js` sentence reworded (3); a per-module import table added, naming the two spread-hidden identifiers (4); the contiguity sentence corrected and a baseline range table added, with `board.js` as two ranges (5); Sections 1 to 3 told to add only their own modules to the manifest (6); the fresh-graph clause removed from Section 1, because `SPLIT_MODULES` is derived from the manifest (7); Section 1 given the `warnings.js` `findSlot` repair, split-the-import rather than re-export (8); fenced allowlist blocks added to Sections 1 to 4 so a section can compile for Codex if it ever spills (9). The run INDEX's stale baseline corrected to `0466f7b` (10). No module boundary and no section boundary changed.
- 2026-09-22: **Section 1 complete (pre-review facts).** Writer Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1`, branch `lane/2026-09-22-board-js-split/S1`, based on `eae574f`. Three modules created as pure code motion: `selection.js` (clearSelection, selectCard, selectSlot), `assign.js` (findSlot, defaultFallbackFor, assignToSlot) and `preview.js` (planPathFor, runTreePathFor, renderPreview). The checker counts 3 statements in each and `board.js` down from 34 to 25, which is the whole of the move; `board.js` drops from 1,399 to 1,229 lines. Manifest updated in the same edit with this section's three modules only: `selection.js` `[[2107, 2139]]`, `assign.js` `[[2140, 2237]]`, `preview.js` `[[3417, 3459]]`, and `board.js` carved to `[[2238, 3416], [3460, 3477]]`. The fresh-graph hook needed no edit, as Lane 0 finding 7 said.
- 2026-09-22: **Section 1 import and export repairs, as landed.** `warnings.js:13` split into `import { findSlot } from './assign.js';` and `import { renderAll } from './board.js';`, with no re-export from `board.js`, so `APP_JS_TEMPORARY_SPLIT_EXPORTS` stays empty. `app.js` repointed: `clearSelection` now from `selection.js`, `renderPreview` from `preview.js`, and the `assignToSlot, defaultFallbackFor, findSlot` re-export split off to `./assign.js`. The export surface is unchanged in content and the exact `deepEqual` holds. Two `board.js` imports became dead and were removed because their only readers left: `DEFAULTS` (used only by `defaultFallbackFor` and `assignToSlot`) and `generatorMod` (used only by `renderPreview`); `MODELS` stays. `board.js` keeps importing `findSlot` from `assign.js`, because `handleChartLayoutChange` still calls it, and gains `assignToSlot`, `clearSelection`, `selectCard`, `selectSlot` and `renderPreview`. `board.js` now also exports `renderTray`, which it did not before, because `selection.js`'s `selectCard` calls it.
- 2026-09-22: **Section 1 deviation, one file outside the envelope allowlist.** `tests/lane-planner-split-checker.test.js:232` asserts `Object.keys(manifest.modules).sort()` with an exact `deepEqual` against a hand-written list of the twelve existing modules. Adding three modules to the manifest fails that assertion, so the list was extended to fifteen. It is the only hardcoded split-module list in the repository (`grep` over `tests/`, `scripts/` and `dashboard/` finds no other). This is required maintenance rather than a judgment call, it touches no page code, and without it the section cannot pass its own `npm test` gate. **Sections 2 and 3 will hit the same assertion and should carry `tests/lane-planner-split-checker.test.js` in their allowlists.** Neither the plan nor the Lane 0 critique predicted it.
- 2026-09-22: **Section 1 gap found for Section 3, in the Lane 0 import table.** `handleChartLayoutChange`, which Section 3 moves to `view.js`, calls `findSlot` (`board.js:1072` after this section's edit). The plan's per-module import table lists `view.js` as needing `buildLayout`, `chartInstance`, `chartMode`, `makeTeam`, `setChartMode`, `state` and `toApiLayout`, and the cross-module sentence after the table names `selection.js`, `columns.js` and `board.js` but not `view.js`. **Section 3 must add `import { findSlot } from './assign.js';` to `view.js`.** A writer following the table literally would ship `view.js` with an undefined `findSlot`, which passes `node --check` and every unit test and fails only when the chart's layout actually changes: the same shape as both of the predecessor's misses and as Lane 0 finding 2.
- 2026-09-22: **Section 1 verification, all from the worktree.** `node --test tests/lane-planner-*.test.js` 504 of 504, at the floor. `npm test` 811 of 811, at the floor. `node --check` clean on all 21 `dashboard/lane-planner/*.js`. `node scripts/check-lane-planner-split.mjs c92a186 --manifest ...` exits 0 with both OK lines and the same five allowlist notes as before the section. `git diff c92a186` empty for `index.html`, `style.css` and `team-chart.css`. `scripts/check-lane-planner-split.allow.json` byte-identical, SHA-256 `e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663` before and after; no new entry was needed, as Lane 0 verified. The journeys were run on the untouched worktree first and then again after the move, both against `baseline/fixed` over a temporary static server on this worktree (`--serve .`): **7 of 7 journeys pass and all 10 screenshots differ by 0 pixels**, the bar the app.js split met. `baseline/fixed/` and `tests/fixtures/lane-planner-split/load-effects.json` were not touched. `sqlite3 data/usage.db 'PRAGMA quick_check;'` returns `ok`, run in `/Users/anthony/Projects/ai-usage-dashboard` because `data/` is absent from this worktree.
- 2026-09-22: **Section 1 hygiene sweep, Haiku 4.5 · low, read-only: 8 of 8 pass.** No em dash or en dash in any of the eight changed files, no trailing whitespace and a single terminating newline each, no debugging artifacts in the changed lines, two-space indentation and no tabs in the three new modules, every import resolving to a file that exists, no duplicate or doubly-sourced import specifier, the manifest valid JSON whose ranges cover 2107 to 3477 with no gap and no overlap, and each new module opening with `// @ts-check` and a block comment as `pool-badges.js` does.
- 2026-09-22: **Section 1 review, Claude Sonnet 5 · high, read-only: PASS.** No blocking and no major finding. The reviewer re-ran every verification command itself and reproduced 504 of 504, 811 of 811, `node --check` clean, the checker exit 0, an empty asset diff against `c92a186` and the allowlist SHA-256 `e5f6f70e...`. It compared all three new modules line by line against `git show eae574f:dashboard/lane-planner/board.js` and found every body, JSDoc and inline comment byte-identical with only import and export lines changed; it confirmed the import completeness case by call site, that `DEFAULTS` and `generatorMod` are genuinely unused in the new `board.js`, that no moved name is re-exported from `board.js`, that `APP_JS_TEMPORARY_SPLIT_EXPORTS` is still empty, and that the cycle members touch each other's bindings only inside function bodies. It judged the `tests/lane-planner-split-checker.test.js` edit right and minimal, and independently confirmed the Section 3 `findSlot` gap, citing `handleChartLayoutChange` at `board.js:1059` calling `findSlot` at `board.js:1072`. Its one MINOR finding, that the Build log, hygiene result and record file are not visible in the staged diff, is expected rather than a defect: the coordinator's 2026-09-22 instruction keeps documentation in the main checkout and the lane branch code-only. Nothing to correct; Section 1 is complete and ready to merge.
- 2026-09-22: **Section 1 committed and pushed.** Commit `6dfa890` on `lane/2026-09-22-board-js-split/S1`, based on `2670b59`, pushed to `origin` after confirming with `gh repo view --json visibility` that `lovelaceaml-hub/ai-usage-dashboard` is PRIVATE. The branch carries the eight code files only; this Build log and `docs/runs/2026-09-22-board-js-split/lanes/S1.md` live in the main checkout instead, per the coordinator's instruction of the same day, so the Build log cannot conflict at merge time. The coordinator merges the branch; rollback while it is the newest section merged is `git revert -m 1 <the merge commit>`. **Section 2 is written up but not started**, envelope at `docs/runs/2026-09-22-board-js-split/orders/S2-envelope.md`, and it is gated on this branch reaching `main`: at the time Section 1 finished, `main` was `d330a0d` and did not contain `6dfa890`, so an S2 worktree cut from `main` would start from a `board.js` that still declares the nine moved functions and would have no `selection.js`, `assign.js` or `preview.js` to import.
- 2026-09-22: **Section 1 merged by the coordinator as `3447ade`.** Verified independently on merged main before the merge was published, not taken from the section's report: 504 of 504 lane-planner tests, 811 of 811 in the full suite, `node --check` clean on all 21 modules, the checker exit 0 with both OK lines, an empty diff against `c92a186` for the three asset files, `data/usage.db` quick_check ok, and `scripts/check-lane-planner-split.allow.json` byte-identical to its pre-plan state at `ad9683e` (SHA-256 `e5f6f70e...`). The parity journeys were rerun by the coordinator against merged main with `--serve .`: 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels. The section's own Sonnet 5 · high read-only review passed with no blocking or major finding.
- 2026-09-22: **One declared deviation accepted at the Section 1 merge.** `tests/lane-planner-split-checker.test.js` was outside Section 1's allowlist, but its line 232 asserts the manifest's module-key list with an exact `deepEqual`, so three new keys break `npm test`. It is the only hardcoded split-module list in the repository. Lane 0 missed it when the allowlists were derived. It is now in Sections 2 and 3's allowlist blocks so the same paperwork does not repeat.
- 2026-09-22: **Two forward findings from Section 1, applied to Interfaces above.** (1) The cross-module import list was incomplete: `view.js` needs `findSlot` from `assign.js`, because `handleChartLayoutChange` calls it at baseline 3150. Missing it would pass `node --check` and every unit test and fail only on a chart layout change, the same shape as Lane 0 finding 2. The prose has been replaced with a full table derived from the baseline bodies with comments stripped, and re-verified by the coordinator. (2) `board.js` now exports `renderTray`, which it did not before, because `selection.js`'s `selectCard` calls it; `renderTray` does not appear in `app.js`, so the export surface is untouched. Section 1 also recorded two header-boundary traps for Section 2, both in that section's envelope.
