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

**Corrected 2026-09-22 after Sections 1 and 2**, which found two entries that matched only
inside comments: `slot.js` does **not** need `restoreFocus` (its only occurrence in the slot
range is the comment at `board.js:561`; the three real calls are in `renderTray` and in
`renderTeamsStrip` and `renderBoard`), and `board.js` does **not** keep `renderWarningBadges`.
Both tables below were re-derived with comments stripped and re-verified. Section 3's three
modules were unaffected by either error.

| Module | External names it must import |
|---|---|
| `selection.js` | `state` |
| `assign.js` | `DEFAULTS`, `announce`, `defaultEffortFor`, `modelById`, `state` |
| `tray.js` | `MODELS`, `currentFocusKey`, `el`, `modelById`, `poolBadgeInfo`, `restoreFocus`, `setCountdownNodeRefs`, `state` |
| `slot.js` | `confirmDialog`, `defaultEffortFor`, `defaultTeamId`, `el`, `modelById`, `nonCoordinatorModels`, `renderWarningBadges`, `slotRegistry`, `state` |
| `columns.js` | `coordinatorModels`, `defaultIntegrationTeamId`, `el`, `makeSlot`, `modelById`, `renderWarningBadges`, `state` |
| `teams-strip.js` | `MODELS`, `TEAM_DEFAULTS`, `currentFocusKey`, `defaultEffortFor`, `el`, `isOverridden`, `keepWarning`, `makeTeam`, `modelById`, `restoreFocus`, `state` |
| `view.js` | `buildLayout`, `chartInstance`, `chartMode`, `makeTeam`, `setChartMode`, `state`, `toApiLayout` |
| `preview.js` | `buildLayout`, `generatorMod`, `state`, `toApiLayout` |
| `board.js` keeps | `announce`, `buildLayout`, `chartInstance`, `checkLayout`, `currentFocusKey`, `isOverridden`, `restartCountdownTick`, `restoreFocus`, `stableSlotUidForWireSlotId`, `state`, `toApiLayout` |

Consumers outside these nine modules also need repointing as each name moves. Section 2 found
one neither this plan nor Lane 0 had listed: **`write-dialog.js` imports `writeStatusFor`**,
which moves to `slot.js`, so it splits its `board.js` import the same way `warnings.js` did in
Section 1. Check every `from './board.js'` in `dashboard/lane-planner/` at the start of each
section rather than trusting a list.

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
- 2026-09-22: **Section 2 complete (pre-review facts).** Writer Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2`, branch `lane/2026-09-22-board-js-split/S2`, based on `33346be`. Gate confirmed first: `git merge-base --is-ancestor 6dfa890 main` succeeds, so the worktree carries Section 1's `selection.js`, `assign.js` and `preview.js`. Two modules created as pure code motion: `tray.js` (renderTray, TOUCH_DRAG_THRESHOLD_PX, touchGhost, startTouchDrag, wireDropTarget) and `slot.js` (renderReadOnlyCompletionReviewerBlock, renderReviewerBlock, ownedPathsDisabledFor, writeStatusFor, renderSlot, laneIdForSlot, removeLastRemovableSlot). The checker counts `tray.js` 5, `slot.js` 7 and `board.js` down from 25 to 13, which is the whole of the move; `board.js` drops from 1,229 to 636 lines. Manifest updated in the same edit with this section's two modules only: `tray.js` `[[2238, 2434]]`, `slot.js` `[[2435, 2830]]`, and `board.js` carved to `[[2831, 3416], [3460, 3477]]`. The fresh-graph hook again needed no edit.
- 2026-09-22: **Section 2 motion proved byte-identical, not asserted.** Each of the seven physical ranges of the pre-section `board.js` was matched as an exact substring of its destination file, each appearing exactly once: `[32,191]` and `[198,219]` in `tray.js`, `[193,196]`, `[221,591]` and `[597,627]` in `slot.js`, `[593,595]` and `[629,1227]` in `board.js`. The only original body lines not carried anywhere are six blank separator lines (192, 197, 220, 592, 596, 628), each of which sat between two declarations that went to different files. `board.js` declares none of the twelve moved statements.
- 2026-09-22: **Section 2 confirmed both header-boundary traps the Section 1 record predicted.** The header `// Rendering: a single slot ...` (pre-section `board.js:193-196`) physically precedes `wireDropTarget` at 198, which went to `tray.js`; the header describes the slot block and went to `slot.js` instead, and `wireDropTarget` now follows `startTouchDrag` under the tray header, with `tray.js`'s module comment recording why. The header `// Rendering: board (columns + integration)` (`board.js:593-595`) physically precedes `laneIdForSlot` at 597, which went to `slot.js`; the header describes the columns and stayed in `board.js` for Section 3.
- 2026-09-22: **Section 2 imports re-derived mechanically, and the spread trap reproduced before it could bite.** Each module's exact line ranges were extracted, comments and string and template literals stripped, and every one of `board.js`'s 36 imported names plus its 25 local declarations tested against each region. The first run of that scan reported `nonCoordinatorModels` as unused by `slot.js`, because the word-boundary pattern treated the leading dot of `...nonCoordinatorModels()` (pre-section `board.js:520`, inside `renderSlot`) as member access: exactly the failure the plan names, reproduced mechanically rather than by reading. The matcher was corrected to neutralise `...` before matching, after which `nonCoordinatorModels` resolved to `slot.js` as the plan's table says. One correction to the plan's own table: **`slot.js` does not need `restoreFocus`.** Its only occurrence in the slot range is inside a comment at pre-section `board.js:437`; the three real calls are at 96 (`renderTray`, so `tray.js`) and 996 and 1193 (`renderTeamsStrip` and `renderBoard`, so `board.js`). The envelope asked for this to be checked because Section 1's scan did not reach it. Everything else in both tables held.
- 2026-09-22: **Section 2 import and export repairs, as landed.** `tray.js` imports `MODELS` (catalog.js), `el` (util.js), `currentFocusKey`, `restoreFocus` (focus.js), `modelById`, `state` (state.js), `poolBadgeInfo`, `setCountdownNodeRefs` (pool-badges.js), `assignToSlot` (assign.js), `clearSelection`, `selectCard` (selection.js) and `renderAll` (board.js). `slot.js` imports `confirmDialog` (dialogs.js), `el` (util.js), `defaultEffortFor`, `defaultTeamId`, `modelById`, `nonCoordinatorModels`, `slotRegistry`, `state` (state.js), `renderWarningBadges` (warnings.js), `clearSelection`, `selectSlot` (selection.js), `wireDropTarget` (tray.js), `renderPreview` (preview.js) and `renderAll` (board.js). `board.js` gained `renderTray` from `tray.js` and `laneIdForSlot`, `removeLastRemovableSlot`, `renderReadOnlyCompletionReviewerBlock`, `renderReviewerBlock`, `renderSlot` from `slot.js`, and dropped ten names whose only readers left: `assignToSlot`, `clearSelection`, `confirmDialog`, `defaultTeamId`, `nonCoordinatorModels`, `poolBadgeInfo`, `selectCard`, `selectSlot`, `setCountdownNodeRefs` and `slotRegistry`; the whole `./dialogs.js` and `./selection.js` import lines went with them. `board.js`'s tail export became `export { initChartMode, renderAll };`, with `removeLastRemovableSlot` and `renderTray` removed rather than re-exported. `selection.js:13` was split into `import { renderAll } from './board.js';` and `import { renderTray } from './tray.js';`, and `write-dialog.js:17` into `import { renderAll } from './board.js';` and `import { writeStatusFor } from './slot.js';`, both the split-the-import treatment Section 1 used on `warnings.js` rather than a re-export. `app.js:39` was split so `ownedPathsDisabledFor`, `removeLastRemovableSlot` and `writeStatusFor` re-export from `./slot.js`; the export surface is unchanged in content, the exact `deepEqual` holds and `APP_JS_TEMPORARY_SPLIT_EXPORTS` is still empty.
- 2026-09-22: **Section 2 deviation, two files outside the envelope's fenced allowlist.** `dashboard/lane-planner/selection.js` and `dashboard/lane-planner/write-dialog.js` were edited. Both edits are required in so many words by the envelope's own "Export and consumer repairs" section, which names `selection.js`'s `renderTray` import and `write-dialog.js:17` explicitly and forbids re-exporting either name from `board.js`; only the fenced `allowlist` block omits them. Each is a one-line import split, touching no page behavior, and without them the two files import names `board.js` no longer exports. Recorded here rather than treated as a judgment call. The `tests/lane-planner-split-checker.test.js` edit was pre-authorized this time: its line 232 list gained `slot.js` and `tray.js`, taking it from fifteen module keys to seventeen.
- 2026-09-22: **Section 2 verification, all from the worktree unless stated.** `node --test tests/lane-planner-*.test.js` 504 of 504, at the floor. `npm test` 811 of 811, at the floor. `node --check` clean on all 23 `dashboard/lane-planner/*.js`. `node scripts/check-lane-planner-split.mjs c92a186 --manifest ...` exits 0 with both OK lines and the same five allowlist notes as before the section, reporting `tray.js` 5, `slot.js` 7 and `board.js` 13, exactly the counts the envelope predicted. `git diff c92a186` empty for `index.html`, `style.css` and `team-chart.css`. `scripts/check-lane-planner-split.allow.json` byte-identical, SHA-256 `e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663`; no new entry was needed. The journeys were run on the untouched worktree first, before any file was written, and again after the move, both against `baseline/fixed` over a temporary static server on this worktree (`--serve .`): **7 of 7 journeys and all 10 screenshots at 0 differing pixels** on both runs, so this section's parity is attributable to this section rather than inherited. `baseline/fixed/` and `tests/fixtures/lane-planner-split/load-effects.json` were not touched. `sqlite3 data/usage.db 'PRAGMA quick_check;'` returns `ok`, run in `/Users/anthony/Projects/ai-usage-dashboard` because `data/` is absent from this worktree.
- 2026-09-22: **Section 2 hygiene sweep, Haiku 4.5 · low, read-only: 7 of 8 pass, and the eighth is not this section's.** Passing: no em dash or en dash in any of the eight changed files, no trailing whitespace and a single terminating newline each, no debugging artifacts in the changed lines, two-space indentation and no tabs in the two new modules, every import specifier resolving to a file that exists, no duplicate or doubly-sourced import specifier in any of the six touched modules, and `tray.js` and `slot.js` each opening with `// @ts-check` and a block comment as `pool-badges.js` does. The one FAIL was the manifest coverage check: the ranges leave a one-line gap at baseline line 161, between `teams.js` ending at 160 and `app.js` resuming at 162. **That gap is pre-existing and harmless, not a Section 2 defect.** It is present in the manifest at `HEAD` and has been since the app.js split; baseline line 161 of `app.js` at `c92a186` is a blank line between two top-level statements; and the checker keys on statement start lines rather than on coverage, which is why it reports exit 0 and both OK lines with the gap in place. Section 1's sweep did not see it because it checked only the 2107 to 3477 span this plan touches. It is left alone rather than closed, because editing the manifest beyond this section's two modules is outside the envelope.
- 2026-09-22: **Section 2 review, Claude Sonnet 5 · high, read-only: PASS.** No blocking, no major and no minor finding. The reviewer re-ran every verification command itself rather than reading the Build log and reproduced 504 of 504, 811 of 811, `node --check` clean, the checker exit 0 with both OK lines and the counts `tray.js` 5, `slot.js` 7, `board.js` 13, an empty asset diff against `c92a186` and the allowlist SHA-256 `e5f6f70e...`. It proved the motion byte for byte with five separate `diff` runs against `git show HEAD:dashboard/lane-planner/board.js`, covering `renderTray`, the touch-drag block, `wireDropTarget`, the reviewer-block and JSDoc region, `ownedPathsDisabledFor` and `writeStatusFor`, `renderSlot`, `laneIdForSlot` and `removeLastRemovableSlot`, with zero diff output. It derived every import independently with its own spread-neutralising script, found zero unused imports across the three files, and **reproduced the spread trap itself**: its first pass, without spread neutralisation, falsely flagged `MODELS` as unused in `board.js`, where it appears only as `...MODELS.map(...)`. It confirmed the ten dropped names appear nowhere in the new `board.js`, **agreed independently that `slot.js` must not import `restoreFocus`** (one occurrence in the module, inside a comment at `slot.js:252`, against two real calls left in `board.js`), confirmed both header-boundary traps were resolved the right way, confirmed no moved name is re-exported from `board.js`, ran the export-surface test directly and saw `APP_JS_TEMPORARY_SPLIT_EXPORTS` still empty, confirmed neither new module reads a cycle member's binding at module-evaluation time, confirmed all eleven Section 3 declarations are still in `board.js`, and confirmed `git status --porcelain` lists exactly the eight claimed files and nothing else. It judged both out-of-allowlist edits the right call and minimal, and verified the line-161 manifest gap is pre-existing. By its brief it did not run the browser journeys and stated that none of its findings depends on them; the writer ran them twice, before and after the move, both 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels.
- 2026-09-22: **Section 2 committed and pushed.** Commit `8b9c7c2` on `lane/2026-09-22-board-js-split/S2`, based on `33346be`, pushed to `origin` after confirming with `gh repo view --json visibility` that `lovelaceaml-hub/ai-usage-dashboard` is PRIVATE. The branch carries the eight code files only; this Build log and `docs/runs/2026-09-22-board-js-split/lanes/S2.md` live in the main checkout instead, per the coordinator's instruction, so the Build log cannot conflict at merge time. The coordinator merges the branch; rollback while it is the newest section merged is `git revert -m 1 <the merge commit>`. **Section 3 is written up but not started**, envelope at `docs/runs/2026-09-22-board-js-split/orders/S3-envelope.md`, and it is gated on this branch reaching `main`: at the time Section 2 finished, `main` was `33346be` and did not contain `8b9c7c2`, so an S3 worktree cut from `main` would start from a `board.js` that still declares the twelve moved functions and would have no `tray.js` or `slot.js` to import.
- 2026-09-22: **Section 2's carry-forward to Section 3, now confirmed three ways.** The `findSlot` gap stands: `handleChartLayoutChange` calls `findSlot`, and Section 3 must add `import { findSlot } from './assign.js';` to `view.js`. Section 1's writer found it, Section 1's Sonnet 5 reviewer confirmed it independently, and Section 2 confirmed it a third time by running its import derivation over the post-Section-2 tree. Three further facts were derived on that tree and written into the S3 envelope rather than left to the plan's prose. (1) The `// Rendering: board (columns + integration)` header, which Section 2 deliberately left in `board.js`, now sits at the top of its body and belongs to `columns.js` with `renderColumn`. (2) `app.js:23` loses four of its five `board.js` names in Section 3 (`addTeam` to `teams-strip.js`, and `handleChartLayoutChange`, `initChartMode` and `initView` to `view.js`), leaving only `renderAll`, and `app.js:39` loses **all** of its `board.js` re-exports, so that line is replaced by one from `teams-strip.js` and one from `view.js` rather than edited. (3) `board.js` keeps `chartInstance` and loses `chartMode` and `setChartMode`, confirming Lane 0 finding 2 mechanically; `board.js` ends with `export { renderAll };` alone. The one remaining spread-hidden identifier is `MODELS` in `renderTeamsStrip`, which Section 2's reviewer independently tripped over and which is named in the S3 envelope.
- 2026-09-22: **Section 2 merged by the coordinator as `23b0568`.** Verified independently on merged main, not taken from the section's report: 504 of 504 and 811 of 811 tests, `node --check` clean on all 23 modules, checker exit 0 with both OK lines and per-module counts `tray.js 5, slot.js 7, board.js 13`, empty asset diff against `c92a186`, `allow.json` byte-identical to `ad9683e`, sqlite quick_check ok, and the parity journeys rerun by the coordinator with `--serve .` at 7 of 7 journeys and 10 of 10 screenshots, 0 differing pixels. The section's Sonnet 5 · high read-only review passed with no blocking, major or minor finding. `board.js` is now 636 lines and 13 top-level statements.
- 2026-09-22: **Two declared deviations accepted at the Section 2 merge**, both one-line import splits the envelope's own prose required by name while its fenced block omitted them: `selection.js` takes `renderTray` from `tray.js`, and `write-dialog.js` takes `writeStatusFor` from `slot.js`. **`write-dialog.js` was a consumer neither this plan nor Lane 0 anticipated.** Interfaces now says to check every `from './board.js'` in `dashboard/lane-planner/` at the start of each section rather than trusting a list.
- 2026-09-22: **Two corrections to this plan's own import table, from Sections 1 and 2.** Both were entries that matched only inside comments, because the first derivation stripped comments for the cross-module pass but not the external one: `slot.js` does not need `restoreFocus`, and `board.js` does not keep `renderWarningBadges`. Both tables were re-derived with comments stripped and re-verified by the coordinator. Section 3's three modules were unaffected by either error.
- 2026-09-22: **Known cosmetic manifest gap, deliberately left alone.** `scripts/check-lane-planner-split.manifest.json` leaves baseline line 161 in no range, between `teams.js` ending at 160 and `app.js` resuming at 162. Verified: baseline line 161 of `app.js` at `c92a186` is a blank line between two statements, and the checker keys on statement start lines, so it exits 0 regardless. It has been there since the app.js split and is not this plan's doing. Section 2 found it in its hygiene sweep and correctly left it, since closing it means editing the manifest outside that section's two modules. **Section 4 may close it as a one-line tidy**, or it can stay; either is fine.
- 2026-09-22: **Section 3 complete (pre-review facts).** Writer Claude Opus 5 · high, worktree `/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3`, branch `lane/2026-09-22-board-js-split/S3`, based on `063fdda`. Gate confirmed first: `git merge-base --is-ancestor 8b9c7c2 main` succeeds, so the worktree carries all six modules from Sections 1 and 2. Three modules created as pure code motion: `columns.js` (renderColumn, renderIntegrationColumn), `teams-strip.js` (renderTeamsStrip, addTeam, deleteTeam) and `view.js` (handleChartLayoutChange, VIEW_KEY, applyView, applyChartMode, initChartMode, initView). The checker counts `columns.js` 2, `teams-strip.js` 3, `view.js` 6 and `board.js` down from 13 to 2, exactly the counts the envelope predicted; `board.js` drops from 636 lines to 90 and now holds only `renderBoard` and `renderAll`. Manifest updated in the same edit with this section's three modules only: `columns.js` `[[2831, 2943]]`, `teams-strip.js` `[[2944, 3260]]`, `view.js` `[[3261, 3371]]`, and `board.js` carved to its final `[[3372, 3416], [3460, 3477]]`. Every module this plan names now exists. The fresh-graph hook again needed no edit, because `SPLIT_MODULES` is read from the manifest.
- 2026-09-22: **Section 3 motion proved byte-identical, not asserted.** Each of the four physical ranges of the pre-section `board.js` was matched as an exact substring of its destination file, each appearing exactly once: `[32,147]` in `columns.js`, `[149,464]` in `teams-strip.js`, `[466,575]` in `view.js` and `[577,634]` in `board.js`. The only lines of the pre-section file not carried verbatim are its module comment and import block (lines 1 to 30), its old tail export `export { initChartMode, renderAll };` (line 636), and five blank separator lines (31, 148, 465, 576, 635), each of which sat between two declarations that went to different files or between the imports and the body. Nothing else changed: no rename, no reformat, no body edit.
- 2026-09-22: **Section 3 imports re-derived mechanically on the post-Section-2 tree.** Each module's exact line range was extracted, comments and string and template literals stripped, `...` neutralised so a spread is not read as member access, and every one of `board.js`'s 32 imported names plus its 13 local declarations tested against each region and against the remainder. The derivation reproduced the envelope's table exactly, with no correction needed for the first time in this plan. The two facts it confirmed independently are the ones three sections have now carried: **`view.js` needs `findSlot` from `assign.js`**, because `handleChartLayoutChange` calls it, and **`board.js` keeps `chartInstance` while losing `chartMode` and `setChartMode`**, because `renderAll` still reads the first and only `applyChartMode` reads the other two. The spread-hidden identifiers `MODELS` and `el` in `renderTeamsStrip` resolved to `teams-strip.js` with the neutralising matcher in place, as Lane 0 finding 4 predicted. A separate unused-import scan over the five touched modules reports zero unused specifiers in any of them.
- 2026-09-22: **Section 3 header boundary, resolved as Section 2 set it up.** The header `// Rendering: board (columns + integration)` (pre-section `board.js:32-34`) opened the file's body and described the columns rather than the declarations that later followed it. It came to `columns.js` with `renderColumn`, and `columns.js`'s module comment records why. `board.js`'s body now begins at `renderBoard`. This closes the second of the two header-boundary traps Section 1 predicted and Section 2 split between itself and this section.
- 2026-09-22: **Section 3 import and export repairs, as landed.** `columns.js` imports `el` (util.js), `coordinatorModels`, `defaultIntegrationTeamId`, `makeSlot`, `modelById`, `state` (state.js), `renderWarningBadges` (warnings.js), `laneIdForSlot`, `removeLastRemovableSlot`, `renderReadOnlyCompletionReviewerBlock`, `renderReviewerBlock`, `renderSlot` (slot.js), `renderPreview` (preview.js) and `renderAll` (board.js), and exports `renderColumn` and `renderIntegrationColumn`, which `board.js` did not export before, through a tail `export { ... };` so both declarations keep their baseline text. `teams-strip.js` imports `MODELS` (catalog.js), `TEAM_DEFAULTS`, `makeTeam` (teams.js), `el` (util.js), `currentFocusKey`, `restoreFocus` (focus.js), `defaultEffortFor`, `modelById`, `state` (state.js), `isOverridden`, `keepWarning` (warnings.js), `renderPreview` (preview.js) and `renderAll` (board.js); its three declarations were already inline `export`s, so it needs no tail export. `view.js` imports `makeTeam` (teams.js), `state` (state.js), `buildLayout`, `toApiLayout` (layout.js), **`findSlot` (assign.js)**, `renderAll` (board.js) and `chartInstance`, `chartMode`, `setChartMode` (app.js), and adds a tail `export { initChartMode };` for the one declaration that was not an inline export. `board.js` gained `renderColumn`, `renderIntegrationColumn` from `columns.js` and `renderTeamsStrip` from `teams-strip.js`, and dropped nineteen names whose only readers left: `MODELS`, `TEAM_DEFAULTS`, `chartMode`, `coordinatorModels`, `defaultEffortFor`, `defaultIntegrationTeamId`, `el`, `findSlot`, `keepWarning`, `laneIdForSlot`, `makeSlot`, `makeTeam`, `modelById`, `removeLastRemovableSlot`, `renderReadOnlyCompletionReviewerBlock`, `renderReviewerBlock`, `renderSlot`, `renderWarningBadges` and `setChartMode`; the whole `./catalog.js`, `./teams.js`, `./assign.js` and `./slot.js` import lines went with them, and `./app.js` narrowed to `chartInstance` alone. `board.js`'s tail export is now `export { renderAll };` and nothing else. `app.js:23` was split three ways, keeping `renderAll` from `./board.js` and taking `addTeam` from `./teams-strip.js` and `handleChartLayoutChange`, `initChartMode`, `initView` from `./view.js`; `app.js:39`, whose eight names all moved, was replaced by one re-export from `./teams-strip.js` and one from `./view.js` and its `./board.js` line deleted. No moved name is re-exported from `board.js`. `app.js`'s export surface is unchanged in content, the exact `deepEqual` holds and `APP_JS_TEMPORARY_SPLIT_EXPORTS` is still empty.
- 2026-09-22: **Section 3 consumer check, run in the worktree rather than trusted.** `grep -rn "from './board.js'" dashboard/lane-planner/` before the edit returned eight lines: `app.js:23`, `app.js:39`, `warnings.js:15`, `slot.js:29`, `tray.js:25`, `selection.js:13`, `write-dialog.js:17` and `layouts-menu.js:23`. All six besides `app.js` import only `renderAll`, which stays in `board.js`, so `app.js` was the only consumer to repoint and the envelope's allowlist was complete. **This section needed no out-of-allowlist edit**: `git status --porcelain` lists exactly the seven files the envelope named, four modified and three new. Sections 1 and 2 each had to declare a deviation here; this one did not.
- 2026-09-22: **Section 3 verification, all from the worktree unless stated.** `node --test tests/lane-planner-*.test.js` 504 of 504, at the floor. `npm test` 811 of 811, at the floor. `node --check` clean on all 26 `dashboard/lane-planner/*.js`. `node scripts/check-lane-planner-split.mjs c92a186 --manifest ...` exits 0 with both OK lines and the same five allowlist notes as before the section, one of which now reads `allowed substitution in function applyChartMode (view.js)` because the statement moved with its module, reporting `columns.js` 2, `teams-strip.js` 3, `view.js` 6 and `board.js` 2. `git diff c92a186` empty for `index.html`, `style.css` and `team-chart.css`. `scripts/check-lane-planner-split.allow.json` byte-identical, SHA-256 `e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663`; no new entry was needed, closing Lane 0's no-setter prediction for the whole plan. The journeys were run on the untouched worktree first, before any file was written, and again after the move, both against `baseline/fixed` over a temporary static server on this worktree (`--serve .`): **7 of 7 journeys and all 10 screenshots at 0 differing pixels** on both runs, so this section's parity is attributable to this section rather than inherited. Journey 7, the chart journey, is the one that would have caught a missing `findSlot` in `view.js`. `baseline/fixed/` and `tests/fixtures/lane-planner-split/load-effects.json` were not touched. `sqlite3 data/usage.db 'PRAGMA quick_check;'` returns `ok`, run in `/Users/anthony/Projects/ai-usage-dashboard` because `data/` is absent from this worktree.
- 2026-09-22: **Section 3 carry-forward for Section 4, two stale comments in `app.js` deliberately left alone.** `app.js:48` says "board.js reads the two chart lets and writes the mode through setChartMode" and `app.js:112` says "board.js's applyChartMode sets the mode". Both now name the wrong module: `applyChartMode` lives in `view.js`, and `board.js` reads only `chartInstance`. They were left unedited because this plan's rule 1 allows only import and export edits to a moved or touched file, and `app.js:112` is a JSDoc block attached to a statement the checker compares against the baseline. **Section 4 should correct both while it updates the module map**, and rerun the checker afterwards to confirm the JSDoc edit does not disturb the statement comparison.
- 2026-09-22: **Section 3 hygiene sweep, Haiku 4.5 · low, read-only: 8 of 8 pass.** No em dash or en dash in any of the seven changed files, no trailing whitespace and a single terminating newline each, no debugging artifacts in the changed lines, two-space indentation and no tabs in the three new modules, all 21 unique import specifiers across the five JavaScript files resolving to a file that exists, no duplicate or doubly-sourced import specifier, the manifest valid JSON with no overlapping range, and each new module opening with `// @ts-check` and a block comment as `pool-badges.js` and `tray.js` do. The one-line gap at baseline 161 was reported as the known pre-existing gap it is, not as a defect, and left alone again; Section 4 may close it.
- 2026-09-22: **Section 3 review, Claude Sonnet 5 · high, read-only: PASS.** No blocking and no major finding, one minor, corrected below. The reviewer re-ran every verification command itself rather than reading this log and reproduced 504 of 504, 811 of 811, `node --check` clean, the checker exit 0 with both OK lines and the counts `columns.js` 2, `teams-strip.js` 3, `view.js` 6 and `board.js` 2, an empty asset diff against `c92a186` and the allowlist SHA-256 `e5f6f70e...`. It proved the motion independently with its own script, matching all four physical ranges of `git show HEAD:dashboard/lane-planner/board.js` byte for byte against their destinations and confirming the non-carried lines are exactly the old header and import block, the five blank separators and the old tail export. It derived every import with its own spread-neutralising script and found zero unused imports in the four modules, confirming `MODELS` is reached only through `...MODELS.map(...)` at `teams-strip.js:83` and `:147`. It confirmed the `// Rendering: board (columns + integration)` header sits in `columns.js` with `renderColumn`, that `view.js:20` imports `findSlot` and `handleChartLayoutChange` calls it, that `board.js` keeps `chartInstance` alone from `app.js`, that `board.js`'s tail export is exactly `export { renderAll };` with no moved name re-exported, that `app.js`'s two lines were split as the envelope specified with the export surface unchanged and `APP_JS_TEMPORARY_SPLIT_EXPORTS` still empty, that the manifest gained only this section's three modules and no other range moved, that the checker test's key list gained exactly the three new names and still sorts correctly, that no top-level statement reads a cycle member's binding at evaluation time, and that `git status --porcelain` lists exactly the seven claimed files. It ran its own `from './board.js'` grep and agreed `app.js` was the only consumer to repoint. It judged the two stale `app.js` comments correctly left for Section 4. By its brief it did not run the browser journeys and stated that none of its findings depends on them; the writer ran them twice, before and after the move.
- 2026-09-22: **Section 3's one minor finding corrected and re-verified.** The reviewer found `teams-strip.js`'s module comment claiming that both `MODELS` and `el` appear in `renderTeamsStrip` only inside a `...spread()`. That is true of `MODELS` and false of `el`, which is called directly dozens of times; the import was right either way, but the stated reason was not. The comment now says `MODELS` is the spread-hidden one and `el` is called directly throughout. Comment only, no statement touched. Re-verified after the correction: `node --check` clean, checker exit 0 with both OK lines, `npm test` 811 of 811, the four-range substring proof still matching each destination exactly once, no em dash or en dash, and `git status --porcelain` still listing exactly the same seven files.
- 2026-09-22: **Section 3 committed and pushed.** Commit `adc470a` on `lane/2026-09-22-board-js-split/S3`, based on `063fdda`, pushed to `origin` after confirming with `gh repo view --json visibility` that `lovelaceaml-hub/ai-usage-dashboard` is PRIVATE. The branch carries the seven code files only; this Build log and `docs/runs/2026-09-22-board-js-split/lanes/S3.md` live in the main checkout instead, per the coordinator's instruction, so the Build log cannot conflict at merge time. The parity journeys were run a third time after the review's minor correction and were 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels again. The coordinator merges the branch; rollback while it is the newest section merged is `git revert -m 1 <the merge commit>`. **This is the last code section: all nine modules the plan names now exist, and `board.js` is 90 lines holding only `renderBoard` and `renderAll`, down from 1,400.** Section 4 is written up but not started, envelope at `docs/runs/2026-09-22-board-js-split/orders/S4-envelope.md`, and it is gated on this branch reaching `main`: Section 4 works on `main` in the shared checkout with no worktree and has nothing to verify until this section is there. At the time Section 3 finished, `main` was `063fdda` and did not contain `adc470a`.
- 2026-09-22: **Section 3 merged as `b1da5ac`, at Anthony's instruction ("1. You").** The Section 3 chat merged its own branch into `main` because the coordinator session that launched it was no longer reachable. Verified independently on merged `main` before the push, not taken from the section's report: 504 of 504 lane-planner tests, 811 of 811 in the full suite, `node --check` clean on all 26 modules, the checker exit 0 with both OK lines and per-module counts `selection.js 3, assign.js 3, tray.js 5, slot.js 7, columns.js 2, teams-strip.js 3, view.js 6, preview.js 3, board.js 2`, an empty diff against `c92a186` for `index.html`, `style.css` and `team-chart.css`, `scripts/check-lane-planner-split.allow.json` byte-identical at SHA-256 `e5f6f70e...`, `sqlite3 data/usage.db 'PRAGMA quick_check;'` returning `ok`, and `board.js` at 90 lines. The parity journeys were rerun on merged `main` with `--serve .`: **7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels.** The section's own Sonnet 5 · high read-only review passed with no blocking or major finding, and its one minor finding was corrected and re-verified before the commit. **No deviation was declared**, the first section of this plan with none: `git status --porcelain` listed exactly the seven allowlisted files.
- 2026-09-22: **All three code sections of this plan are now on `main`.** `board.js` is 90 lines holding only `renderBoard` and `renderAll`, down from 1,400, and every one of the nine modules the plan names exists: `selection.js`, `assign.js`, `tray.js`, `slot.js`, `columns.js`, `teams-strip.js`, `view.js`, `preview.js` and `board.js`. `scripts/check-lane-planner-split.allow.json` ends the code work byte-identical to how it started, which closes Lane 0's no-setter prediction for the whole plan. **Section 4, the completion section, is now unblocked**: envelope at `docs/runs/2026-09-22-board-js-split/orders/S4-envelope.md`, gate `git merge-base --is-ancestor adc470a main`, which `b1da5ac` satisfies. It works on `main` in the shared checkout with no worktree, is Claude Sonnet 5 · high, and its review tier is a completion review rather than an interim one.

### Rollback table

Newest first. Revert in this order, because later sections import earlier modules. After any
revert, run `npm test` and the cold-load check.

| Section | Merge commit | Revert command |
|---|---|---|
| Section 3: columns.js, teams-strip.js, view.js | `b1da5ac` | `git revert -m 1 b1da5ac` |
| Section 2: tray.js, slot.js | `23b0568` | `git revert -m 1 23b0568` |
| Section 1: selection.js, assign.js, preview.js | `3447ade` | `git revert -m 1 3447ade` |

Known-good point for the whole plan: **`ad9683e`**, main at the completion of the app.js split.
