# Section 6 kickoff envelope

Setup: frontier · high (fallback: balanced · medium) · Lane: Claude, Sonnet 5 · high writes (fallback Opus 5 · high) · Agents: none · Review: controller = Sonnet 5 · high, completion review, read-only · Hygiene: Haiku 4.5 · low sweep before the review

## Execution envelope
- Project / unit: Lane Planner app.js split (September 2026), Section 6: Verify, document, back up. This is the last section and the completion review for the whole plan.
- Lane: Claude. The plan's own table gives Section 6 to Sonnet 5 · high; Anthony's "Opus writes" override covered Sections 1 to 5 only, so Sonnet writes this one unless he says otherwise.
- Read first: /Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md (the whole plan including its Build log, which now records all five section merges); /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/INDEX.md; the five lane records in /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/lanes/; /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/research/L0-critique.md (confirm every finding is resolved); /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/decisions/followup-layouts-menu-escape.md.
- Worktree: none. This section works in the shared checkout `/Users/anthony/Projects/ai-usage-dashboard` on `main`, single writer, because its job is to verify and document what is already merged and to push. Check `git status` is clean before starting; if another writer is in that checkout, stop and ask.
- In scope, in this order:
  1. **Verify on main.** Every verification command in the plan: `node --test tests/lane-planner-*.test.js`, `npm test`, `node --check` over collector, dashboard, scripts and tests, `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`, `sqlite3 data/usage.db 'PRAGMA quick_check;'` (must return `ok`), and the cold-load check `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url "http://127.0.0.1:8990/lane-planner?mock=1"`. `git diff c92a186 -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css` must still be empty across the whole plan, not only since the last section.
  2. **Real walkthrough** at http://127.0.0.1:8990/lane-planner on desktop and at 375 px phone width, per AGENTS.md: tab keyboard navigation, current provider values, the layouts menu (including the Escape behavior the approved exception added), the write dialog's preview (never click Save, Delete or Confirm), a drag and a tap-to-assign, and the team chart in both planned and live mode. Say plainly what you exercised.
  3. **Side-by-side for Anthony.** Baseline screenshots are in `docs/runs/2026-09-22-lane-planner-split/baseline/`; put the live-versus-baseline pairs in front of him and get his acknowledgement before calling the plan complete. Section 1's deviation 3 explains why the comparison set is the `?mock=1` set and why countdown numbers are ignored.
  4. **Document.** Add a module map to `docs/HANDOFF.md` and `README.md`: the Interfaces contract table updated to what actually shipped, which means the real import lists and export lists of the twelve modules as they stand on main, not the plan's pre-split estimates. Note the five permanent app.js exports beyond the baseline 46 (`chartInstance`, `chartMode`, `setChartMode`, `runViewInstance`, `syncPlanIdValidity`) and why each exists. Update the AGENTS.md active-plan line: the split is finished, so the freeze on `dashboard/lane-planner/*.js` lifts.
  5. **Rollback table.** List every section's merge commit in the Build log in one place, with the newest-first revert order from the plan's "Release, rollback and caching".
  6. **Back up.** Confirm the GitHub remote is private, then push main. Sections 1 to 5 deliberately did not push; main is ahead of origin by the whole plan.
  7. **Clean up.** Remove the five lane worktrees under `/Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/` and their `lane/2026-09-22-lane-planner-split/S*` branches once main holds every merge. Write the ledger rows.
  8. **INDEX.md**: mark S5 and S6 landed, fill the artifacts rows, and move the Escape follow-up out of "Deferred follow-ups" since it shipped.
- Open items to settle or carry, all recorded across Sections 3, 4 and 5:
  - **Coverage gap, decide and record:** `keepWarning` (warnings.js) is reached by no unit test and by none of the seven journeys. Its wiring is exercised through `swapSlotWithFallback`, but a change inside `keepWarning` itself would not be caught. Either add a focused test or record it as an accepted gap with a reason.
  - **Pre-existing, observed not changed:** a modal prompt opened over the layouts menu does not close on a synthesized Escape; it reproduces identically on the unmodified baseline.
  - `docs/runs/2026-09-22-lane-planner-split/baseline/live/` was never captured; Section 1's deviation 3 explains why. Decide whether it is still wanted.
- Protected / out of scope: `dashboard/lane-planner/index.html`, `style.css`, `team-chart.css`; any further code motion (the plan is finished, and splitting `board.js` further is explicitly a later, separate plan); `tests/fixtures/lane-planner-split/load-effects.json` and `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/`, which must never be re-recorded; `config/`, `data/` (live local state, never commit); `scripts/install.sh` and every LaunchAgent; other plans' files.
- Acceptance: every verification command passes on main; Anthony has seen the side-by-side and said so; `git status` clean; the remote is private and at the same commit as main; README, HANDOFF and AGENTS.md match what shipped; every section's merge commit is listed in one rollback table; the worktrees and lane branches are gone; ledger rows written.
- Completion output: what works now with the live link, how it was verified, what was backed up and where, which findings were deferred and where they live, and any remaining limitation Anthony must handle.
- Record file: docs/runs/2026-09-22-lane-planner-split/lanes/S6.md
- Board: pending
- Critique: Lane 0 landed and fully resolved; no new critic for this section.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md
/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split
/Users/anthony/Projects/ai-usage-dashboard/docs/HANDOFF.md
/Users/anthony/Projects/ai-usage-dashboard/README.md
/Users/anthony/Projects/ai-usage-dashboard/AGENTS.md
/Users/anthony/Projects/README.md
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-page.test.js
```
(the test file only if the `keepWarning` coverage decision is to add a test; no other code file changes in this section, and `docs/runs/.../baseline/` stays read-only.)

## Safety facts
- No worktree: this section works on main in the shared checkout as the plan says. Confirm `git status` is clean and no other writer is active before the first edit.
- The collector serves `dashboard/` straight from /Users/anthony/Projects/ai-usage-dashboard, so main is already live. Nothing in this section should change what the page does.
- **This section pushes.** Confirm the remote is private first (`gh repo view --json isPrivate`). Push main only; never force-push, never push another branch.
- Never re-record `load-effects.json` or `baseline/fixed/`.
- If http://127.0.0.1:8990 does not answer, one `launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector` is allowed; do not debug the collector in this section.
- No credentials are involved. `data/` holds live local state: never commit it.
- Gate: the plan's Build log must show Section 5 landed with its merge commit, and `git -C /Users/anthony/Projects/ai-usage-dashboard log --oneline main` must include **3d8efc2**. If either is missing, stop and report.
