# Run: 2026-09-22-lane-planner-split

Plan ID: 2026-09-22-lane-planner-split
Plan file: /Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md
Runner: steps (sequential, one section per fresh chat)
Started: 2026-09-22T12:00Z
Coordinator: each section's own chat (Section 1: Claude Opus 5 · high)
Completed: 2026-09-22T21:20Z
Status: **COMPLETE.** All six sections landed. app.js 5,086 lines to 388, eleven focused modules, page byte-identical to its pre-split baseline, freeze lifted, main pushed to the private remote.

## Baselines

| Repo | Path | Branch | Baseline HEAD |
|---|---|---|---|
| ai-usage-dashboard | /Users/anthony/Projects/ai-usage-dashboard | main | c92a186 (code baseline; Section 1 started from 249fd25, dashboard/ identical) |

## Lanes

| Lane | Title | State | Model | Worktree | Review | Depends on |
|---|---|---|---|---|---|---|
| L0 | Plan critic | landed | gpt-5.6-sol · high (Codex, read-only) | none | none | none |
| S1 | Safety net before any code moves | landed | Claude Opus 5 · high | /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S1 | PASS (Sonnet 5 · high) | none |
| S2 | Finish the safety net, then move teams, helpers, focus handling, mock API and state | landed | Claude Opus 5 · high | /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S2 | PASS (Sonnet 5 · high) | S1 |
| S3 | Move team and layout assembly, warnings and pool badges | landed | Claude Opus 5 · high | /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S3 | PASS (Sonnet 5 · high) | S2 |
| S4 | Move selection, tray, slot and board rendering (one board.js) | landed | Claude Opus 5 · high | /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S4 | PASS (Sonnet 5 · high) | S3 |
| S5 | Move the layouts menu and the write dialog | landed | Claude Opus 5 · high | /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S5 | PASS (Sonnet 5 · high) | S4 |
| S6 | Verify, document, back up | landed | Claude Opus 5 · high (fallback for Sonnet 5 · high) | none (main, shared checkout) | completion review, this section | S1 to S5 |

## Folders

- lanes/: one file per lane (work order, result, review). Front matter fields: lane, title, state, model, runner, worktree, review, depends_on, updated.
- research/: attacker output and critique briefs.
- decisions/: decisions log and integration rulings.
- logs/: coordinator events, one file per event.
- board/: rule diagram page and generated lane board.

## Follow-ups: all resolved

Nothing is deferred out of this plan.

- **Escape closes the Layouts menu** ([decision](decisions/followup-layouts-menu-escape.md)): filed from Section 2's journey 1, **shipped** 2026-09-22 as Anthony's approved exception to the freeze, landed on main between Sections 2 and 3 (commit 81c24a2). Section 6 verified it live with real keypresses at desktop and 375 px. Resolved.
- **`keepWarning` coverage gap** (carried from Section 3): **resolved in Section 6 with a focused test**, not an accepted gap. It drives the real team-card Keep anyway click handler and was mutation checked (deleting the `isOverridden` guard fails it; dropping the `teamId` fails it). Details in [lanes/S6.md](lanes/S6.md).
- **`baseline/live/` screenshots** (open since Section 1's deviation 3): **closed, not deferred**, by Anthony's decision on 2026-09-22. The code has already moved, so a live-mode set captured now could not serve as pre-split evidence, and the mock set proved parity at 0 differing pixels.

## Known and accepted, not defects of this plan

- **Corrected 2026-09-22:** Section 6 first reported that Escape does not close the Write plan dialog. That was a tooling artefact, not app behavior. A bare native `<dialog>` with no app code on it ignores the same synthesized Escape, so the browser tool cannot reach the platform's dialog close path. No `cancel` listener is registered on `#write-dialog` and nothing prevents default, so by the HTML spec a real Escape closes it. No code change was made. Details in [lanes/S6.md](lanes/S6.md).
- A modal prompt opened over the Layouts menu does not close on a synthesized Escape. Same cause as above, and it reproduces identically on the unmodified baseline.

## Later, separate plan

- Splitting `board.js` (1,400 lines) further. Deliberately out of scope here: its four ranges call each other in both directions, so a pure-motion pass had to keep them together (Lane 0 finding 8).

## Artifacts

- Rule diagram: not produced (single sequential lane, no lane board required by the shared policy for a one-writer Steps run)
- Lane board: not produced, same reason
- Plan: [PLAN-2026-09-LANE-PLANNER-SPLIT.md](../../PLAN-2026-09-LANE-PLANNER-SPLIT.md), status COMPLETE, with the whole-plan rollback table at the end of its Build log
- Shipped module map: [docs/HANDOFF.md](../../HANDOFF.md) ("Lane Planner module map"), summarised in [README.md](../../../README.md)
- Parity baseline: `baseline/fixed/` (7 journeys, 10 screenshots), recorded on the untouched tree; the live compare set is byte-identical to it
- Parity tooling: `baseline/journeys.mjs`, `scripts/check-lane-planner-split.mjs` with `--manifest`
- Lane records: [S1](lanes/S1.md), [S2](lanes/S2.md), [S3](lanes/S3.md), [S4](lanes/S4.md), [S5](lanes/S5.md), [S6](lanes/S6.md); critique [L0-critique.md](research/L0-critique.md), all findings resolved

<!-- lane: L0 state: landed model: gpt-5.6-sol worktree: none review: none updated: 2026-09-22T12:30Z -->
<!-- lane: S1 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S1 review: pass updated: 2026-09-22T12:55Z -->
<!-- lane: S2 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S2 review: pass updated: 2026-09-22T16:40Z -->
<!-- lane: S3 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S3 review: pass updated: 2026-09-22T18:55Z -->
<!-- lane: S4 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S4 review: pass updated: 2026-09-22T20:10Z -->
<!-- lane: S5 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S5 review: pass updated: 2026-09-22T20:45Z -->
<!-- lane: S6 state: landed model: opus-5 worktree: none review: pass updated: 2026-09-22T21:20Z -->
