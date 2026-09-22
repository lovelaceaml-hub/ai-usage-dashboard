# Section 2 kickoff envelope: the tray and slot rendering

Setup: frontier · high (fallback: balanced · medium) · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high, same worktree) · Agents: none · Review: controller Sonnet 5 · high, read-only · Hygiene: Haiku 4.5 · low before the review

## Gate, check this before any other work

1. The plan's Build log must show **Section 1 complete, reviewed PASS, committed and pushed**, dated 2026-09-22.
2. **`main` must contain Section 1's commit `6dfa890`.** Check with
   `git -C /Users/anthony/Projects/ai-usage-dashboard merge-base --is-ancestor 6dfa890 main`.
   If it does not, **stop and report**: Section 1 was pushed but not yet merged when this
   envelope was written (`main` was `d330a0d`). A worktree cut from an unmerged `main` starts
   from a `board.js` that still declares Section 1's nine functions and has no `selection.js`,
   `assign.js` or `preview.js` to import, so every instruction below would be wrong.

## Execution envelope

- Project / unit: Lane Planner board.js split (September 2026), **Section 2: The tray and slot rendering**.
- Lane: Claude, Opus 5 · high. If the Claude weekly runs out mid-section, spill to Sonnet 5 · high **in the same worktree** and record it in the Build log.
- Read first:
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md`, the whole plan **including its Build log**
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/INDEX.md`
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S1.md`, Section 1's record, which carries the two boundary traps below and the Section 3 gap
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/research/L0-critique.md`, for the evidence behind the plan's corrections
- Worktree: **`/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2`**, branch `lane/2026-09-22-board-js-split/S2`, created from `main` once the gate above passes. Work there, not in `/Users/anthony/Projects/ai-usage-dashboard`.
- **Where each edit goes** (the coordinator's rule, 2026-09-22): code in the worktree, documentation in the main checkout. Append Build log entries to the plan and write `docs/runs/2026-09-22-board-js-split/lanes/S2.md` in `/Users/anthony/Projects/ai-usage-dashboard`, never on the branch. That is what stops the Build log conflicting at merge.

## In scope

Create two modules in `dashboard/lane-planner/`, as pure code motion, 593 baseline lines, the largest section:

- `tray.js`: `renderTray`, `TOUCH_DRAG_THRESHOLD_PX`, `touchGhost`, `startTouchDrag`, `wireDropTarget` (baseline `[2238, 2434]`, 197 lines)
- `slot.js`: `renderReadOnlyCompletionReviewerBlock`, `renderReviewerBlock`, `ownedPathsDisabledFor`, `writeStatusFor`, `renderSlot`, `laneIdForSlot`, `removeLastRemovableSlot` (baseline `[2435, 2830]`, 396 lines)

`renderSlot` alone is 249 baseline lines and is a single function that pure motion cannot divide.

**Manifest, this section's two modules only.** Add `tray.js` `[[2238, 2434]]` and `slot.js` `[[2435, 2830]]`, and in the same edit carve both out of `board.js`'s current `[[2238, 3416], [3460, 3477]]`, leaving `board.js` as `[[2831, 3416], [3460, 3477]]`. Adding a module this section does not create makes the checker demand its statements in `app.js`, where they are not, and it fails. The fresh-graph hook still needs no edit; it derives `SPLIT_MODULES` from the manifest.

**`tests/lane-planner-split-checker.test.js` is in scope for this section**, though the plan's own allowlist block does not list it. Line 232 asserts `Object.keys(manifest.modules).sort()` with an exact `deepEqual`, so adding two modules breaks it and `npm test` cannot pass without extending the list. Section 1 hit this first and recorded it; it is the only hardcoded split-module list in the repository.

```allowlist
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2/dashboard/lane-planner/board.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2/dashboard/lane-planner/tray.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2/dashboard/lane-planner/slot.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2/dashboard/lane-planner/app.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2/scripts/check-lane-planner-split.manifest.json
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2/tests/lane-planner-split-checker.test.js
```

`tests/lane-planner-split-checker.test.js` is in this allowlist deliberately. Its line 232
asserts the manifest's module-key list with an exact `deepEqual`, so adding `tray.js` and
`slot.js` breaks it. Section 1 had to change it from outside its own allowlist; the coordinator
accepted that as a declared deviation and added it here so Section 2 does not repeat the
paperwork. It is the only hardcoded split-module list in the repository.

## Two boundary traps Section 1 found by reading the file

The plan's rule 6 says a declaration's preceding `// ---` section header travels with the declaration **it describes**. In this section that twice means the header does **not** travel with the declaration that physically follows it. Both were verified on the post-Section-1 tree:

1. `board.js:193` is the header `// Rendering: a single slot (shared by writer/critic/researcher and the nested reviewer / completion-reviewer sub-slots)`, and the very next declaration at `board.js:198` is `wireDropTarget`, which belongs to **tray.js**. The header describes the slot block, so it belongs to **slot.js**. Do not carry it into `tray.js`.
2. `board.js:593` is the header `// Rendering: board (columns + integration)`, and the very next declaration at `board.js:597` is `laneIdForSlot`, which belongs to **slot.js** along with `removeLastRemovableSlot`. The header describes the columns, so it **stays in `board.js`** for Section 3 to take to `columns.js`.

## The spread trap, which cost the predecessor an afternoon

An identifier used only inside a `...name()` spread is easy to miss when computing imports, and a missing import passes `node --check` and every unit test and fails only when that render path runs. The two at risk here are named by Lane 0 finding 4:

- `nonCoordinatorModels` and `el` at baseline `board.js:644`, inside `renderSlot`, going to **slot.js**
- `MODELS` and `el` in `renderTeamsStrip`, which stays in `board.js` this section and goes to `teams-strip.js` in Section 3

Derive the imports mechanically rather than by reading: extract each module's exact line range, strip comments and strings, and test every currently imported name against the extracted text and against the remainder. Section 1 did this and it is what caught that `board.js` could drop `DEFAULTS` and `generatorMod` but had to keep `findSlot`.

Section 1's mechanical derivation, on the post-Section-1 tree, gave this starting point. **Re-derive it rather than trusting it**, because the plan's own tables were wrong twice:

| Module | External names | Names from Section 1's modules | Names still in board.js |
|---|---|---|---|
| `tray.js` | `MODELS`, `currentFocusKey`, `el`, `modelById`, `poolBadgeInfo`, `restoreFocus`, `setCountdownNodeRefs`, `state` | `assignToSlot`, `clearSelection`, `selectCard` | `renderAll` |
| `slot.js` | `confirmDialog`, `defaultEffortFor`, `defaultTeamId`, `el`, `modelById`, `nonCoordinatorModels`, `renderWarningBadges`, `slotRegistry`, `state` | `assignToSlot`, `clearSelection`, `selectSlot`, `renderPreview` | `renderAll`, `wireDropTarget` (tray.js) |

Note `slot.js` needs `wireDropTarget` from `tray.js`, and `tray.js` needs nothing from `slot.js`. Also check `restoreFocus` for `slot.js`, which the plan's table lists but Section 1's scan did not reach.

## Export and consumer repairs

`board.js` currently exports `initChartMode`, `removeLastRemovableSlot`, `renderAll`, `renderTray`. After this section:

- `renderTray` moves to `tray.js`. `selection.js` imports `renderTray` from `board.js` today and must be repointed at `tray.js`. **Do not re-export it from `board.js`.**
- `removeLastRemovableSlot` moves to `slot.js` and is on `app.js`'s export surface (`app.js:36`), so that re-export moves to `./slot.js`.
- `ownedPathsDisabledFor` and `writeStatusFor` move to `slot.js` and are on `app.js`'s export surface; repoint both.
- `write-dialog.js:17` is `import { renderAll, writeStatusFor } from './board.js';` and `writeStatusFor` moves here. Split that import the way Section 1 split `warnings.js`, rather than re-exporting.
- `app.js`'s export surface must come out **unchanged in content**; the test is an exact `deepEqual` and `APP_JS_TEMPORARY_SPLIT_EXPORTS` must still be empty.

## Protected, out of scope

- **Section 3's modules.** Do not create `columns.js`, `teams-strip.js` or `view.js`, and do not move their declarations. `board.js` keeps them this section.
- `scripts/check-lane-planner-split.allow.json` must end this section **byte-identical**, SHA-256 `e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663`. Lane 0 verified no setter substitution is needed anywhere in this plan. If you believe you need a new entry, **stop and report, do not add one.**
- **Never re-record** `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` or `tests/fixtures/lane-planner-split/load-effects.json`. If a journey differs, the code is wrong, not the baseline.
- `data/` is live local state, gitignored, and absent from the worktree. Never commit or modify it.
- `index.html`, `style.css` and `team-chart.css` must stay byte-identical to `c92a186`.
- No deploy, no collector restart, no `scripts/install.sh`.

## Acceptance

Pure code motion. The page looks and behaves exactly as it does now. Both modules exist, `board.js` no longer declares their twelve statements, and every verification command passes from the worktree.

## Verify (from the worktree)

```
cd /Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S2
node --test tests/lane-planner-*.test.js    # never drops below 504
npm test                                    # never drops below 811 (no deps to install)
for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done
node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json
git diff c92a186 -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css   # must be empty
shasum -a 256 scripts/check-lane-planner-split.allow.json   # e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663
```

After the manifest edit the checker should report `board.js` down to 13 statements, with `tray.js` 5 and `slot.js` 7. Section 1 finished with `board.js` at 25.

Then the journeys, which are the gate that actually matters, and which this section needs more than either of its neighbours because it moves the tray and slot rendering that the unit tests never exercise:

```
node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --serve .
```

`--serve .` starts a temporary static server over the worktree, which is how a worktree is checked before it merges; it needs no running collector. The bar is **0 differing pixels** on all ten screenshots and 7 of 7 journeys. **Run the journeys before trusting a move, not after committing it**, and run them once on the untouched worktree first so a difference can be attributed to this section rather than inherited.

`sqlite3 data/usage.db 'PRAGMA quick_check;'` has no meaning in the worktree. Run it in `/Users/anthony/Projects/ai-usage-dashboard` if you want it, and say which tree you ran it in.

## Completion output

Append the Build log pre-review facts to the plan in the main checkout, run the Haiku 4.5 · low hygiene sweep, then the Sonnet 5 · high read-only review, record the result, commit and push the lane branch, and write the record file. Then stop and hand off Section 3 without starting it.

- Record file: `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S2.md`
- Board: pending, none published for this plan

## Carry forward to Section 3

`handleChartLayoutChange` calls `findSlot`, and Section 3 moves that function to `view.js`, but the plan's per-module import table lists no `findSlot` for `view.js`. **Section 3 must add `import { findSlot } from './assign.js';` to `view.js`.** Both Section 1's writer and its Sonnet 5 reviewer confirmed this independently. Leave the note in place for Section 3; it is not this section's to fix.

## Safety facts

- Private GitHub remote `lovelaceaml-hub/ai-usage-dashboard`, visibility confirmed private on 2026-09-22. Push the lane branch; the coordinator merges to `main`.
- No credentials are involved anywhere in this section.
- The collector runs on loopback `127.0.0.1:8990`. Do not restart it, do not broaden the bind address.
