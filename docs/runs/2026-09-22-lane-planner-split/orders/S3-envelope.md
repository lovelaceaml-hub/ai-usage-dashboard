# Section 3 kickoff envelope

Setup: frontier · high (fallback: balanced · high) · Lane: Claude, Opus 5 · high writes (Anthony's override, 2026-09-22) · Agents: none · Review: controller = Sonnet 5 · high, read-only (routing row for Claude-written diffs is gpt-5.6-terra; its alternate while Codex primary is high) · Hygiene: Haiku 4.5 · low sweep before the review

## Execution envelope
- Project / unit: Lane Planner app.js split (September 2026), Section 3: Move team and layout assembly, warnings and pool badges
- Lane: Claude (Opus 5 · high writes; Anthony's override recorded in the Build log 2026-09-22T12:00Z)
- Read first: /Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md (the whole plan including its Build log; Interfaces is the contract); /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/INDEX.md; /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/lanes/S2.md (what Section 2 built and its deviations, especially the contract-table import differences and the missing-import lesson)
- In scope: create `dashboard/lane-planner/layout.js` (baseline lines 1204 to 1831), `warnings.js` (1832 to 2002) and `pool-badges.js` (2003 to 2106, with `COUNTDOWN_TICK_MS`, `countdownNodeRefs` and `countdownTimerHandle`) from app.js at c92a186, verbatim, with import and export lines only. `pool-badges.js` gains `export function setCountdownNodeRefs(refs) { countdownNodeRefs = refs; }`, and `renderTray` (still in app.js) makes setter substitution 1: `countdownNodeRefs = freshCountdownRefs;` becomes `setCountdownNodeRefs(freshCountdownRefs);`. Record both in `scripts/check-lane-planner-split.allow.json` (`substitutions`: name `renderTray`, from and to exactly as above; `added`: name `setCountdownNodeRefs`), each with a reason. app.js imports the new modules and keeps re-exporting every name it exported at c92a186 (the page test locks all 46; `buildLayout`, `buildLayoutForSave`, `toApiLayout`, `toSavedLayoutPayload`, `swapSlotWithFallback`, `formatResetCountdown`, `poolBadgeInfo`, `serverCountdownText`, `tickCountdownNodes` now come from the new modules).
- Import rules: work out every import from the moved code, not only from the contract table (Section 2 found the table off in three places). Modules that board.js will own later are still in app.js, so warnings.js imports those names from `./app.js`, which makes {app, layout, warnings} part of the one allowed cycle: no member may read or call another member's binding while it loads. `pool-badges.js` imports only below the cycle (state.js and siblings) and must not import app.js. Scan for names used behind a spread (`...name()`), inside template `${...}`, and in ternary branches; the import-completeness test in `tests/lane-planner-split-checker.test.js` must pass.
- Also in scope: the Build log entry in the plan, `docs/runs/2026-09-22-lane-planner-split/lanes/S3.md`, the S3 row of `INDEX.md`, and the Section 4 envelope `docs/runs/2026-09-22-lane-planner-split/orders/S4-envelope.md`.
- Protected / out of scope: `dashboard/lane-planner/index.html`, `style.css`, `team-chart.css` (must not change); the six sibling modules (catalog, dialogs, generator, rules, run-view, team-chart); the five modules Section 2 created except for import and export lines; every line range assigned to board, layouts-menu or write-dialog (Sections 4 and 5); the Part A tooling and its baselines (`tests/fixtures/lane-planner-split/load-effects.json`, `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/`), which must never be re-recorded; `collector/`; `config/`, `data/` (live local state, never commit); `scripts/install.sh` and every LaunchAgent; other plans' files; Sections 4 to 6.
- Acceptance: every verification command in the plan passes from the worktree; the manifest check passes with layout, warnings and pool-badges added and every board, layouts-menu and write-dialog statement still in app.js; the allowlist holds exactly substitution 1 and `setCountdownNodeRefs`; the load-effects test matches the fixture; `journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed` passes (all seven journeys, all ten screenshots); at least 497 lane-planner and 804 full-suite tests pass; no em or en dash in any added line; after merge, the cold-load check against http://127.0.0.1:8990/lane-planner?mock=1 passes.
- Verify: from the worktree, `node --test tests/lane-planner-*.test.js`, `npm test`, `for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done`, `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`, `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --serve /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S3`, `git diff --stat main -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css` (must be empty). Run the journeys before committing: the unit tests never render slots, the tray or the board. After merge: `curl -sI http://127.0.0.1:8990/lane-planner/app.js` (Cache-Control: no-cache) and `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url "http://127.0.0.1:8990/lane-planner?mock=1"`. No collector restart is needed (static files revalidate on every load since Section 2).
- Completion output: Build log facts (what moved, the merge commit for rollback, test counts, deviations, setup-line accuracy), changed files, verification evidence including the journeys result, review result, commit and push status (confirm the private remote first), limitations, and the Section 4 handoff with its copy box.
- Record file: docs/runs/2026-09-22-lane-planner-split/lanes/S3.md
- Board: pending
- Critique: Lane 0 landed and fully resolved; no new critic for this section.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/layout.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/warnings.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/pool-badges.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/teams.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/util.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/focus.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/api.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/state.js
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.allow.json
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-page.test.js
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-split-checker.test.js
/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split
/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md
```
(teams, util, focus, api and state: import and export lines only. The two test files: only if a moved export needs a test adjustment that keeps every assertion as strong.)

## Safety facts
- Work in a worktree: `git -C /Users/anthony/Projects/ai-usage-dashboard worktree add /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S3 -b lane/2026-09-22-lane-planner-split/S3 main`. No npm dependencies; tests run as is.
- The collector serves `dashboard/` straight from /Users/anthony/Projects/ai-usage-dashboard, so merging to main is the release. Merge only after every check and the review pass, record the merge commit in the Build log (it is the rollback point). Rollback before Section 4 merges: `git revert -m 1 <S3 merge commit>`; after later merges, newest first (see the plan's "Release, rollback and caching").
- Never re-record `load-effects.json` or `baseline/fixed/`; a baseline recorded after a move proves nothing.
- If http://127.0.0.1:8990 does not answer, one `launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector` is allowed; do not debug the collector in this section.
- No credentials are involved. `data/` holds live local state: never commit it.
- Gate: the plan's Build log must show Section 2 landed with its merge commit; `git -C /Users/anthony/Projects/ai-usage-dashboard log --oneline main` must include Section 2's commits 920abda and fa62f18. If either is missing, stop and report.
