# Run: 2026-09-22-lane-planner-split

Plan ID: 2026-09-22-lane-planner-split
Plan file: /Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md
Runner: steps (sequential, one section per fresh chat)
Started: 2026-09-22T12:00Z
Coordinator: each section's own chat (Section 1: Claude Opus 5 · high)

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
| S6 | Verify, document, back up | planned | pending | pending | pending | pending |

## Folders

- lanes/: one file per lane (work order, result, review). Front matter fields: lane, title, state, model, runner, worktree, review, depends_on, updated.
- research/: attacker output and critique briefs.
- decisions/: decisions log and integration rulings.
- logs/: coordinator events, one file per event.
- board/: rule diagram page and generated lane board.

## Deferred follow-ups

- [Escape should close the Layouts menu](decisions/followup-layouts-menu-escape.md) - filed from Section 2's journey 1, shipped 2026-09-22 as Anthony's approved exception to the freeze, before Section 3. Section 6 moves this line out of Deferred.
- `keepWarning` (warnings.js) is reached by no unit test and by none of the seven journeys. Carried from Section 3 for Section 6 to settle: add a focused test or record it as an accepted gap.

## Artifacts

- Rule diagram: pending
- Lane board: pending

<!-- lane: L0 state: landed model: gpt-5.6-sol worktree: none review: none updated: 2026-09-22T12:30Z -->
<!-- lane: S1 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S1 review: pass updated: 2026-09-22T12:55Z -->
<!-- lane: S2 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S2 review: pass updated: 2026-09-22T16:40Z -->
<!-- lane: S3 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S3 review: pass updated: 2026-09-22T18:55Z -->
<!-- lane: S4 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S4 review: pass updated: 2026-09-22T20:10Z -->
<!-- lane: S5 state: landed model: opus-5 worktree: /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S5 review: pass updated: 2026-09-22T20:45Z -->
<!-- lane: S6 state: planned model: pending worktree: pending review: pending updated: 2026-09-22T12:00Z -->
