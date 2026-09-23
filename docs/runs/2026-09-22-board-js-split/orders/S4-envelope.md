# Section 4 kickoff envelope: verify, document, back up

Setup: frontier · high (fallback: balanced · medium) · Lane: Claude Sonnet 5 · high writes (fallback Opus 5 · high) · Agents: none · Review: controller Sonnet 5 · high, **completion review** · Hygiene: Haiku 4.5 · low before the review

This is the **completion boundary** of the board.js split. All three code sections are done. This
section moves no code; it proves the merged result, writes the documentation the plan owes, and
cleans up.

## Gate, check this before any other work

1. The plan's Build log must show **Section 3 complete, reviewed PASS, committed and pushed**,
   dated 2026-09-22.
2. **`main` must contain Section 3's commit.** Check with

   ```
   git -C /Users/anthony/Projects/ai-usage-dashboard merge-base --is-ancestor adc470a main
   ```

   If it fails, **stop and report**: Section 3 was pushed but not yet merged when this envelope
   was written (`main` was `063fdda`). Until it merges, `main` still has a 636-line `board.js`
   that declares the eleven moved functions and has no `columns.js`, `teams-strip.js` or
   `view.js`, so every count, line number and module-map entry below would be wrong.
3. Sections 1 and 2 are already in: `3447ade` merged Section 1 and `23b0568` merged Section 2.

## Execution envelope

- Project / unit: Lane Planner board.js split (September 2026), **Section 4: Verify, document, back up**.
- Lane: Claude Sonnet 5 · high. If it runs out mid-section, spill to Opus 5 · high in the same
  checkout and record it in the Build log.
- **Worktree: none.** This section works on `main` in the shared checkout at
  `/Users/anthony/Projects/ai-usage-dashboard`. No code moves, so there is no lane branch and no
  merge for the coordinator to do. Commit to `main` directly and push.
- Read first:
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md`, the whole plan **including its Build log**, which is the source of truth for what moved where
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S3.md`, `lanes/S2.md` and `lanes/S1.md`, the three completed section records
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/research/L0-critique.md`, for the evidence behind the plan's corrections

## In scope

### 1. Rerun every verification command on merged `main`

Do not read results off the Build log. Run them yourself, from
`/Users/anthony/Projects/ai-usage-dashboard`:

```
node --test tests/lane-planner-*.test.js    # never drops below 504
npm test                                    # never drops below 811
for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done
node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json
git diff c92a186 -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css   # must be empty
shasum -a 256 scripts/check-lane-planner-split.allow.json   # e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663
sqlite3 data/usage.db 'PRAGMA quick_check;'   # ok, and this time it means something: data/ is present here
node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --serve .
```

Expected on merged `main`: the checker exit 0 with both OK lines, the same five allowlist notes,
and per-module counts `selection.js 3, assign.js 3, tray.js 5, slot.js 7, columns.js 2,
teams-strip.js 3, view.js 6, preview.js 3, board.js 2`. The journeys are 7 of 7 and 10 of 10 at
**0 differing pixels**. `board.js` is 90 lines.

**Never re-record** `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` or
`tests/fixtures/lane-planner-split/load-effects.json`. If a journey differs, the merge is wrong,
not the baseline: stop and report.

### 2. A real walkthrough, not only the scripted journeys

At `http://127.0.0.1:8990/lane-planner`, on desktop and at a 375 px viewport: load a preset, add
and remove a slot, open the layouts menu, switch to the chart view and back, toggle planned and
live chart mode, add and delete a team, and tab through the board with the keyboard. **Never
click Save, Delete or Confirm** in the write dialog. Show Anthony a live versus baseline
comparison and get his acknowledgement before calling the plan complete.

The collector binds to loopback. Do not restart it, do not broaden the bind address, do not run
`scripts/install.sh`. If it is not already serving, say so rather than starting it yourself.

### 3. Documentation this section owns

- **`docs/HANDOFF.md`**: replace the "Lane Planner module map" with the nine new modules, giving
  each module's real imports and exports, read from the files rather than from the plan's tables,
  which have been wrong four times in this plan's life.
- **`README.md`**: update its summary of the module map the same way.
- **`AGENTS.md`**: update the active-plan paragraph. The board.js split is complete; say so, lift
  any freeze language, and point at this plan's Build log and rollback table the way the
  paragraph currently does for the app.js split. Add the two commands a future change to these
  modules should run: `npm test` and
  `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`.
- **`docs/PLAN-2026-09-BOARD-JS-SPLIT.md`**: flip the status line from "approved, Steps mode, not
  started" to complete, and add a **rollback table** at the end of the Build log listing every
  section's merge commit in revert order, exactly as the app.js split's plan does.
- **`/Users/anthony/Projects/README.md`**: refresh this project's status line if it names the
  split. One line, at most 20 words, no dated progress notes.
- `docs/runs/2026-09-22-board-js-split/INDEX.md`: mark S3 merged and S4 done when it is.

### 4. Two optional tidies, both already recorded in the Build log

Either is fine to do or to leave; say which you chose.

- **The stale `app.js` comments.** `dashboard/lane-planner/app.js:48` says "board.js reads the two
  chart lets and writes the mode through setChartMode" and `app.js:112` says "board.js's
  applyChartMode sets the mode". Both now name the wrong module: `applyChartMode` lives in
  `view.js`, and `board.js` reads only `chartInstance`. Section 3 left them because the plan's
  rule 1 allows only import and export edits to a touched file, and `app.js:112` is a JSDoc block
  attached to a statement the checker compares against the baseline. Section 3's reviewer agreed
  that was right for a code-motion section. **If you correct them, rerun the checker afterwards**
  and confirm it still exits 0 with both OK lines; a JSDoc edit that disturbs the statement
  comparison is a reason to revert the comment, not to touch the allowlist.
- **The cosmetic manifest gap at baseline line 161**, between `teams.js` ending at 160 and
  `app.js` resuming at 162. Baseline line 161 of `app.js` at `c92a186` is a blank line between two
  top-level statements, and the checker keys on statement start lines rather than coverage, so it
  exits 0 either way. It predates this plan.

### 5. Cleanup and backup

- Confirm the remote is private with `gh repo view --json visibility` before any push.
  `lovelaceaml-hub/ai-usage-dashboard` was confirmed PRIVATE on 2026-09-22.
- Remove the three lane worktrees and their branches once `main` has all three merges:
  `/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1`, `.../S2` and `.../S3`, and the
  branches `lane/2026-09-22-board-js-split/S1`, `/S2` and `/S3` locally and on `origin`. Check
  `git -C /Users/anthony/Projects/ai-usage-dashboard branch --merged main` first; do not delete a
  branch that is not merged.
- Write the ledger rows for this plan's agent runs.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/docs/HANDOFF.md
/Users/anthony/Projects/ai-usage-dashboard/README.md
/Users/anthony/Projects/ai-usage-dashboard/AGENTS.md
/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md
/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/INDEX.md
/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S4.md
/Users/anthony/Projects/README.md
```

Plus `dashboard/lane-planner/app.js` **only** if you take the optional comment tidy.

## Protected, out of scope

- **No code motion.** All nine modules exist and are correct. Do not move, rename or reshape a
  declaration. If you find a real defect, stop and report it rather than fixing it inside a
  documentation section.
- `scripts/check-lane-planner-split.allow.json` must stay byte-identical, SHA-256
  `e5f6f70e56203727fa0b3e482bbff4d749c1c6afb75acb0f0071e4f5b8f5c663`. **No section of this plan
  needed a new entry**, which closed Lane 0's no-setter prediction for the whole plan. If you
  believe you need one, stop and report.
- `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` and
  `tests/fixtures/lane-planner-split/load-effects.json`: never re-record.
- `index.html`, `style.css` and `team-chart.css` must stay byte-identical to `c92a186`.
- `data/` is live local state and gitignored. Never commit or modify it.
- No deploy, no collector restart, no `scripts/install.sh`. Merging to `main` is the release: the
  collector serves `dashboard/` straight from the repository with `Cache-Control: no-cache`, so a
  merge takes effect on the next page load.

## Acceptance

Merged `main` passes every verification command; the live page looks and behaves as it did before
the plan started, confirmed by Anthony on a real walkthrough as well as by the journeys; the
module map in `docs/HANDOFF.md`, `README.md` and `AGENTS.md` describes the nine modules as they
actually are; the plan is marked complete with a rollback table; the worktrees and lane branches
are gone; and the private remote has everything.

## Completion output

Append the Build log completion facts to the plan, run the Haiku 4.5 · low hygiene sweep, then the
Sonnet 5 · high **completion review**, record the result, commit and push, and write the record
file. There is no Section 5 and no further handoff: report the plan complete to Anthony with what
works now, the direct link, how it was verified, what was backed up, and anything still open.

- Record file: `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S4.md`
- Board: pending, none published for this plan

## Safety facts

- Private GitHub remote `lovelaceaml-hub/ai-usage-dashboard`, visibility confirmed private on
  2026-09-22. This section pushes to `main` directly, because it creates no lane branch.
- No credentials are involved anywhere in this section.
- The collector runs on loopback `127.0.0.1:8990`. Do not restart it, do not broaden the bind
  address.
- The completion review is the plan's last gate. Parallel-plan completion follows the integration
  lane's review, not each section's own, so do not call the plan complete before that review
  passes.
