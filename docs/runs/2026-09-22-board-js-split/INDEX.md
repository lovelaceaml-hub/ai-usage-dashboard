# Run: 2026-09-22-board-js-split

Plan ID: 2026-09-22-board-js-split
Plan file: /Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md
Runner: steps (sequential, one section per fresh chat)
Handoffs: **automatic** (Anthony, 2026-09-22). Each section's chat launches the next section's
chat itself when its own work is complete, reviewed, committed and pushed, and still prints the
copy box as a fallback. Destructive actions, production deploys and Anthony-only decisions still
stop and ask. Documentation edits (the plan's Build log, this tree) go in the main checkout at
/Users/anthony/Projects/ai-usage-dashboard; only code changes go in a section's worktree, so the
Build log never conflicts at merge.
Started: 2026-09-22 (Lane 0 done)
Status: **COMPLETE 2026-09-22.** All four sections done. Sections 1 to 3 merged as `3447ade`, `23b0568` and `b1da5ac`; Section 4 verified merged `main`, wrote the documentation and cleaned up, and its completion review passed. `board.js` is 90 lines holding only `renderBoard` and `renderAll`, down from 1,400, and all nine modules exist. No worktree and no lane branch survives. There is no Section 5.

## Baselines

| Repo | Path | Branch | Baseline HEAD |
|---|---|---|---|
| ai-usage-dashboard | /Users/anthony/Projects/ai-usage-dashboard | main | `0466f7b` (main; `ad9683e` was the app.js split's completion, and the two commits since are documentation only). Statement baseline for the checker stays `c92a186`. |

## Lanes

| Lane | Title | State | Model | Worktree | Review | Depends on |
|---|---|---|---|---|---|---|
| L0 | Plan critic | **done** | Claude Opus 5 · high, read-only (Anthony's lane change 2026-09-22, replacing gpt-5.6-sol) | none | none | none |
| S1 | The acyclic leaves and selection (preview.js, assign.js, selection.js) | **merged** `3447ade` | Claude Opus 5 · high | removed after merge | Sonnet 5 · high, PASS | L0 (done) |
| S2 | The tray and slot rendering (tray.js, slot.js) | **merged** `23b0568` | Claude Opus 5 · high | removed after merge | Sonnet 5 · high, PASS | S1 (merged) |
| S3 | Columns, teams strip and view toggles (columns.js, teams-strip.js, view.js) | **merged** `b1da5ac` | Claude Opus 5 · high | removed in S4 | Sonnet 5 · high, PASS | S2 (merged) |
| S4 | Verify, document, back up | **done** | Claude Opus 5 · high (the declared fallback; the chat opened on Opus) | none (main) | completion review, Sonnet 5 · high, PASS | S1 to S3 (all merged) |

## Folders

- lanes/: one file per lane (work order, result, review). Front matter fields: lane, title, state, model, runner, worktree, review, depends_on, updated.
- orders/: the kickoff envelope for each lane.
- research/: attacker output and critique briefs.
- decisions/: decisions log and integration rulings.
- logs/: coordinator events, one file per event.

## What this plan inherits

No safety-net section is needed. Every tool this plan depends on was built and proven by
the app.js split and lives in this same repository:

- `scripts/check-lane-planner-split.mjs` with `--manifest` and `scripts/check-lane-planner-split.manifest.json`
- `scripts/check-lane-planner-split.allow.json` (three substitutions, two additions; must not grow without a recorded reason)
- `docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs` and its baseline `baseline/fixed/`, which the live page still matches byte for byte
- `tests/fixtures/lane-planner-split/load-effects.json` and the load-effects test
- `tests/helpers/lane-planner-fresh-graph.mjs`, whose module list is the one piece of test plumbing this plan must extend

**Never re-record** `baseline/fixed/` or `load-effects.json`.

## Open questions for Lane 0 (all answered, Lane 0 done)

1. Are the nine module boundaries right, or is there a better seam?
2. Is the cycle analysis correct, in particular that `assign.js` and `preview.js` fall below the cycle?
3. The plan claims no setter substitution is needed, so the allowlist must stay byte-identical. Check that against `touchGhost`, `TOUCH_DRAG_THRESHOLD_PX` and `VIEW_KEY`.
4. Are the two placement judgments (`laneIdForSlot` and `removeLastRemovableSlot` in `slot.js`) acceptable, or should they go to `columns.js` with their caller?

## Artifacts

- Plan: [PLAN-2026-09-BOARD-JS-SPLIT.md](../../PLAN-2026-09-BOARD-JS-SPLIT.md)
- Predecessor: [the app.js split](../../PLAN-2026-09-LANE-PLANNER-SPLIT.md), complete, and its [run tree](../2026-09-22-lane-planner-split/INDEX.md)

<!-- lane: L0 state: done model: opus-5 worktree: none review: none updated: 2026-09-22T22:05Z -->
<!-- lane: S1 state: merged model: opus-5 worktree: removed review: pass updated: 2026-09-22T22:35Z -->
<!-- lane: S2 state: merged model: opus-5 worktree: removed review: pass updated: 2026-09-22T23:05Z -->
<!-- lane: S3 state: merged model: opus-5 worktree: removed review: pass updated: 2026-09-23T01:25Z -->
<!-- lane: S4 state: done model: opus-5 worktree: none review: pass updated: 2026-09-23T01:25Z -->
