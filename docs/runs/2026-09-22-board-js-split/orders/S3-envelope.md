# Section 3 kickoff envelope: columns, the teams strip and the view toggles

Setup: frontier · high (fallback: balanced · medium) · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high, same worktree) · Agents: none · Review: controller Sonnet 5 · high, read-only · Hygiene: Haiku 4.5 · low before the review

## Gate, check this before any other work

1. The plan's Build log must show **Section 2 complete, reviewed PASS, committed and pushed**, dated 2026-09-22.
2. **`main` must contain Section 2's commit.** Check with

   ```
   git -C /Users/anthony/Projects/ai-usage-dashboard merge-base --is-ancestor 8b9c7c2 main
   ```

   If it fails, **stop and report**: Section 2 was pushed but not yet merged when this envelope
   was written (`main` was `33346be`). A worktree cut from an unmerged `main` starts from a
   `board.js` that still declares Section 2's twelve functions and has no `tray.js` or `slot.js`
   to import, so every line number and every instruction below would be wrong.

## Execution envelope

- Project / unit: Lane Planner board.js split (September 2026), **Section 3: Columns, the teams strip and the view toggles**. This is the last code section; Section 4 verifies and documents.
- Lane: Claude, Opus 5 · high. If the Claude weekly runs out mid-section, spill to Sonnet 5 · high **in the same worktree** and record it in the Build log.
- Read first:
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md`, the whole plan **including its Build log**
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S2.md`, Section 2's record, which carries the corrected import table and the `restoreFocus` correction
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S1.md` and `research/L0-critique.md` for the evidence behind the plan's corrections
- Worktree: **`/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3`**, branch `lane/2026-09-22-board-js-split/S3`, created from `main` once the gate above passes. Work there, not in `/Users/anthony/Projects/ai-usage-dashboard`.
- **Where each edit goes** (the coordinator's rule, 2026-09-22): code in the worktree, documentation in the main checkout. Append Build log entries to the plan and write `docs/runs/2026-09-22-board-js-split/lanes/S3.md` in `/Users/anthony/Projects/ai-usage-dashboard`, never on the branch. Sections 1 and 2 both proved this keeps the Build log from conflicting at merge.

## In scope

Create three modules in `dashboard/lane-planner/`, as pure code motion, 541 baseline lines:

- `columns.js`: `renderColumn`, `renderIntegrationColumn` (baseline `[2831, 2943]`, 113 lines)
- `teams-strip.js`: `renderTeamsStrip`, `addTeam`, `deleteTeam` (baseline `[2944, 3260]`, 317 lines)
- `view.js`: `handleChartLayoutChange`, `VIEW_KEY`, `applyView`, `applyChartMode`, `initChartMode`, `initView` (baseline `[3261, 3371]`, 111 lines)

**Manifest, these three modules only.** Add the three ranges above and in the same edit carve
them out of `board.js`'s current `[[2831, 3416], [3460, 3477]]`, finishing `board.js` as
`[[3372, 3416]]`, `[[3460, 3477]]`. After this section the checker should report `columns.js`
2, `teams-strip.js` 3, `view.js` 6 and `board.js` 2, and every module the plan names exists.
Section 2 finished with `board.js` at 13.

`tests/lane-planner-split-checker.test.js` is in the allowlist again. Its line 232 asserts the
manifest's module-key list with an exact `deepEqual`; Section 2 left it at seventeen keys and
three more break it.

```allowlist
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3/dashboard/lane-planner/board.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3/dashboard/lane-planner/columns.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3/dashboard/lane-planner/teams-strip.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3/dashboard/lane-planner/view.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3/dashboard/lane-planner/app.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3/scripts/check-lane-planner-split.manifest.json
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3/tests/lane-planner-split-checker.test.js
```

**Consumer check, run by the coordinator on merged main after Section 2 (`23b0568`).** Every
remaining `from './board.js'` in `dashboard/lane-planner/` was listed: `app.js:23`, `app.js:39`,
`selection.js:13`, `layouts-menu.js:23`, `slot.js:29`, `tray.js:25`, `write-dialog.js:17` and
`warnings.js:15`. All of them except `app.js` import only `renderAll`, which stays in
`board.js`, so **`app.js` is the only consumer this section repoints** and the allowlist above
is complete. `app.js:23` keeps `renderAll` and loses its other four names; `app.js:39`'s
`board.js` re-export line disappears entirely, because all eight of its names move to
`teams-strip.js` or `view.js`. Do the same grep yourself before you finish, as Section 2's
`write-dialog.js` surprise showed a list can go stale.

If a consumer outside this list imports a name you move, repair it the way Sections 1 and 2
did, by splitting the import rather than re-exporting, and record it as a declared deviation.
Section 2 had to do this for `selection.js` and `write-dialog.js`, both named in its envelope
prose but missing from its fenced block. **`layouts-menu.js` is the one to check first** this
section: grep every `from './board.js'` in `dashboard/lane-planner/` before you start.

## The header-boundary trap Section 2 left you, already resolved in your favour

The plan's rule 6 says a `// ---` section header travels with the declaration it **describes**,
not the one that physically follows it. Section 2 hit this twice. One half is now yours:

`board.js` currently opens its body (line 32, immediately after the imports) with the header
`// Rendering: board (columns + integration)`, followed by `renderColumn` at line 36. Section 2
deliberately left that header in `board.js` rather than carrying it into `slot.js` with
`laneIdForSlot`, because it describes the columns. **It belongs to `columns.js`, so take it
with `renderColumn`.** After it leaves, `board.js`'s body begins at `renderBoard`.

## The spread trap

An identifier used only inside a `...name()` spread is easy to miss when computing imports, and
a missing import passes `node --check` and every unit test and fails only when that render path
runs. Section 2 reproduced this mechanically before it could bite: a word-boundary matcher that
treats the leading dot of `...nonCoordinatorModels()` as member access reports the name as
unused. **The one at risk in this section is `MODELS` and `el` in `renderTeamsStrip`**, named by
Lane 0 finding 4.

Derive the imports mechanically rather than by reading: extract each module's exact line range,
strip comments and string and template literals, neutralise `...` so a spread is not read as
member access, and test every currently imported name against each extracted region and against
the remainder. Sections 1 and 2 both did this and both found something the plan's prose had
wrong.

Section 2's mechanical derivation, run on the post-Section-2 tree, gives this starting point.
**Re-derive it rather than trusting it**, because the plan's own tables have now been wrong three
times.

| Module | External names | Cross-module names |
|---|---|---|
| `columns.js` | `coordinatorModels`, `defaultIntegrationTeamId`, `el`, `makeSlot`, `modelById`, `renderWarningBadges`, `state` | `laneIdForSlot`, `removeLastRemovableSlot`, `renderReadOnlyCompletionReviewerBlock`, `renderReviewerBlock`, `renderSlot` from `slot.js`; `renderPreview` from `preview.js`; `renderAll` from `board.js` |
| `teams-strip.js` | `MODELS`, `TEAM_DEFAULTS`, `currentFocusKey`, `defaultEffortFor`, `el`, `isOverridden`, `keepWarning`, `makeTeam`, `modelById`, `restoreFocus`, `state` | `renderPreview` from `preview.js`; `renderAll` from `board.js` |
| `view.js` | `buildLayout`, `chartInstance`, `chartMode`, `makeTeam`, `setChartMode`, `state`, `toApiLayout` | **`findSlot` from `assign.js`**; `renderAll` from `board.js` |
| `board.js` keeps | `announce`, `buildLayout`, `chartInstance`, `checkLayout`, `currentFocusKey`, `isOverridden`, `restartCountdownTick`, `restoreFocus`, `stableSlotUidForWireSlotId`, `state`, `toApiLayout` | `renderTray` from `tray.js`; `renderColumn`, `renderIntegrationColumn` from `columns.js`; `renderTeamsStrip` from `teams-strip.js`; `renderPreview` from `preview.js` |

**`view.js` needs `findSlot` from `assign.js`**, because `handleChartLayoutChange` calls it. The
plan's per-module import table does not list it. Section 1's writer found this, Section 1's
Sonnet 5 reviewer confirmed it independently, and Section 2 confirmed it a third time
mechanically on the post-Section-2 tree. Following the plan's table literally would ship an
undefined `findSlot` that passes `node --check` and every unit test and fails only when the
chart's layout actually changes.

**`board.js` keeps `chartInstance` but loses `chartMode` and `setChartMode`** (Lane 0 finding 2,
confirmed mechanically by Section 2): `renderAll` still reads `chartInstance`, while `chartMode`
and `setChartMode` leave with `applyChartMode`. Deleting the whole `./app.js` import would pass
`node --check` and all 504 tests and fail only in the journeys.

## Export and consumer repairs

After Section 2, `board.js`'s export surface is `renderTeamsStrip`, `addTeam`, `deleteTeam`,
`handleChartLayoutChange`, `VIEW_KEY`, `applyView`, `applyChartMode` and `initView` as inline
`export`s, plus the tail line `export { initChartMode, renderAll };`. Every one of those except `renderAll` moves this section,
so `board.js` ends with `export { renderAll };` and nothing else.

- **`app.js:23`** is `import { addTeam, handleChartLayoutChange, initChartMode, initView, renderAll } from './board.js';`. Four of those five move: `addTeam` to `teams-strip.js`, and `handleChartLayoutChange`, `initChartMode` and `initView` to `view.js`. Only `renderAll` stays. Split the line three ways.
- **`app.js:39`** is the re-export `export { VIEW_KEY, addTeam, applyChartMode, applyView, deleteTeam, handleChartLayoutChange, initView, renderTeamsStrip } from './board.js';`. After this section **none** of those names is in `board.js`: `addTeam`, `deleteTeam` and `renderTeamsStrip` go to `teams-strip.js`, and `VIEW_KEY`, `applyChartMode`, `applyView`, `handleChartLayoutChange` and `initView` go to `view.js`. Replace the line with two re-exports and delete the `./board.js` one.
- `app.js`'s export surface must come out **unchanged in content**; the test is an exact `deepEqual` and `APP_JS_TEMPORARY_SPLIT_EXPORTS` must still be empty.
- Do not re-export a moved name from `board.js`. Sections 1 and 2 both split the import instead, and that is what keeps `APP_JS_TEMPORARY_SPLIT_EXPORTS` empty.

## Protected, out of scope

- `scripts/check-lane-planner-split.allow.json` must end this section **byte-identical**, SHA-256 `e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663`. Lane 0 verified no setter substitution is needed anywhere in this plan, and `VIEW_KEY`, the one non-function binding you move, is read only by `applyView` and `initView`, both coming with it. If you believe you need a new entry, **stop and report, do not add one.**
- **Never re-record** `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` or `tests/fixtures/lane-planner-split/load-effects.json`. If a journey differs, the code is wrong, not the baseline.
- `data/` is live local state, gitignored, and absent from the worktree. Never commit or modify it.
- `index.html`, `style.css` and `team-chart.css` must stay byte-identical to `c92a186`.
- No deploy, no collector restart, no `scripts/install.sh`. Section 4 owns `docs/HANDOFF.md`, `README.md` and the `AGENTS.md` active-plan line; do not update them here.

## Acceptance

Pure code motion. The page looks and behaves exactly as it does now. All three modules exist,
`board.js` holds only `renderBoard` and `renderAll`, and every verification command passes from
the worktree.

## Verify (from the worktree)

```
cd /Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S3
node --test tests/lane-planner-*.test.js    # never drops below 504
npm test                                    # never drops below 811 (no deps to install)
for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done
node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json
git diff c92a186 -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css   # must be empty
shasum -a 256 scripts/check-lane-planner-split.allow.json   # e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663
```

Then the journeys, which are the gate that actually matters:

```
node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --serve .
```

`--serve .` starts a temporary static server over the worktree and needs no running collector.
The bar is **0 differing pixels** on all ten screenshots and 7 of 7 journeys. **Run the journeys
once on the untouched worktree first**, before writing any file, so a later difference can be
attributed to this section rather than inherited, and **again before you trust a move**, not
after committing it. Journey 7 is the chart journey, which is the one that would catch a missing
`findSlot` in `view.js`.

A cheap extra proof Section 2 used and recommends: after the move, take each physical line range
of the pre-section `board.js` and assert it appears exactly once as a literal substring of its
destination file. Anything not carried should be blank separator lines only.

`sqlite3 data/usage.db 'PRAGMA quick_check;'` has no meaning in the worktree. Run it in
`/Users/anthony/Projects/ai-usage-dashboard` if you want it, and say which tree you ran it in.

## Completion output

Append the Build log pre-review facts to the plan in the main checkout, run the Haiku 4.5 · low
hygiene sweep, then the Sonnet 5 · high read-only review, record the result, commit and push the
lane branch, and write the record file. Then hand off Section 4 without starting it, and **do
not create Section 4's setup until the coordinator has merged your branch into `main`**: Section
4 works on `main` in the shared checkout and has nothing to verify until this section is there.

- Record file: `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S3.md`
- Board: pending, none published for this plan

## Safety facts

- Private GitHub remote `lovelaceaml-hub/ai-usage-dashboard`, visibility confirmed private on 2026-09-22. Push the lane branch; the coordinator merges to `main`.
- No credentials are involved anywhere in this section.
- The collector runs on loopback `127.0.0.1:8990`. Do not restart it, do not broaden the bind address.
