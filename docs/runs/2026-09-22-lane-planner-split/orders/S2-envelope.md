# Section 2 kickoff envelope

Setup: frontier · high (fallback: balanced · high) · Lane: Claude, Opus 5 · high writes (Anthony's override, 2026-09-22) · Agents: none · Review: controller = Sonnet 5 · high, read-only (routing row for Claude-written diffs is gpt-5.6-terra; its alternate while Codex primary is high) · Hygiene: Haiku 4.5 · low sweep before the review

## Execution envelope
- Project / unit: Lane Planner app.js split (September 2026), Section 2: Finish the safety net, then move teams, helpers, focus handling, mock API and state
- Lane: Claude (Opus 5 · high writes; Anthony's override recorded in the Build log 2026-09-22T12:00Z)
- Read first: /Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md (the whole plan including its Build log; the Interfaces section was rewritten 2026-09-22T16:13Z and is the contract for this section); /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/INDEX.md; /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/lanes/S1.md (what Section 1 built: the checker, the page-test module set, capture.mjs)
- In scope, Part A (on the untouched tree, committed before any code moves):
  1. `tests/helpers/lane-planner-fresh-graph.mjs` (test-only `module.registerHooks` resolve hook that copies the importer's `?t=` onto every split module listed in the manifest and onto nothing else), registered by `tests/lane-planner-page.test.js`, plus a test that two `freshApp()` calls get distinct `state` objects and distinct `state.js` module instances.
  2. A load-effects test (new file `tests/lane-planner-load-effects.test.js` or inside the page test) that imports a fresh graph in mock mode with instrumented document and window listeners, timers, `fetch` and dynamic imports, and compares the recorded list with `tests/fixtures/lane-planner-split/load-effects.json`, which you record on the untouched graph and commit before any move.
  3. Checker `--manifest <file>` mode in `scripts/check-lane-planner-split.mjs`, the manifest `scripts/check-lane-planner-split.manifest.json` (every Interfaces line range to its module, including modules later sections create), and behavior tests in `tests/lane-planner-split-checker.test.js` (a statement in the wrong module fails; a statement for a not-yet-created module must still be in app.js; today's tree passes).
  4. `docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs` built from `capture.mjs` as specified in Interfaces ("Journeys and screenshot parity": frozen clock 2026-09-22T12:00:00Z, fixed viewports, seven journeys as DOM facts in `journeys.json`, ten screenshots, 0.1 percent over 8 per channel threshold, `--record` and `--compare`), and its baseline recorded with `--record docs/runs/2026-09-22-lane-planner-split/baseline/fixed` from a temporary static server over the untouched worktree's `dashboard/` with `?mock=1`.
  5. `Cache-Control: no-cache` on static file responses in `collector/lib/http-server.js` (API responses keep `no-store`), with a test in `tests/design-static.test.js` (the existing static-serving test, which starts the real server) asserting the header on `/lane-planner/app.js`.
- In scope, Part B (the moves): create `dashboard/lane-planner/teams.js`, `util.js`, `focus.js`, `api.js` and `state.js` from the Interfaces line ranges, with the imports and exports in the contract table; `app.js` imports them and re-exports every name it exported at c92a186 (the page test locks all 46). Pure code motion: no body edits except import and export lines; no setter substitution is needed in this section and the allowlist stays empty. `teams.js` imports only `./catalog.js`.
- Also in scope: the Build log entry in the plan, `docs/runs/2026-09-22-lane-planner-split/lanes/S2.md`, the S2 row of `INDEX.md`, and the Section 3 envelope `docs/runs/2026-09-22-lane-planner-split/orders/S3-envelope.md` for the handoff.
- Protected / out of scope: `dashboard/lane-planner/index.html`, `style.css`, `team-chart.css` (must not change); the six existing sibling modules (catalog, dialogs, generator, rules, run-view, team-chart); every line range assigned to layout, warnings, pool-badges, board, layouts-menu or write-dialog (Sections 3 to 5); any collector change other than the one static cache header; `config/`, `data/` (live local state, never commit); `scripts/install.sh` and every LaunchAgent except the one collector restart named below; other plans' files; Sections 3 to 6.
- Acceptance: every verification command in the plan passes from the worktree; the manifest check passes with teams, util, focus, api and state created and every other statement still in app.js; the allowlist is empty; the load-effects test matches the fixture recorded before the moves; `journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed` passes (all seven journeys, all ten screenshots); at least 486 lane-planner and 792 full-suite tests pass, plus the new ones; no em or en dash in any changed file; after merge and the collector restart, `curl -sI http://127.0.0.1:8990/lane-planner/app.js` shows `Cache-Control: no-cache` and the cold-load check against http://127.0.0.1:8990/lane-planner?mock=1 passes.
- Verify: from the worktree, `node --test tests/lane-planner-*.test.js`, `npm test`, `for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done`, `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`, `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url <temporary static server>/lane-planner?mock=1`, `git diff --stat main -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css` (must be empty). After merge: `launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector`, the curl header check, and the cold-load `journeys.mjs --compare` against the live page.
- Completion output: Build log facts (what shipped in Part A and Part B, the merge commit for rollback, test counts, deviations, setup-line accuracy), changed files, verification evidence including the journeys result, review result, commit and push status (confirm the private remote first), limitations, and the Section 3 handoff with its copy box.
- Record file: docs/runs/2026-09-22-lane-planner-split/lanes/S2.md
- Board: pending
- Critique: Lane 0 landed (docs/runs/2026-09-22-lane-planner-split/research/L0-critique.md); all its findings are resolved in the plan as of 2026-09-22T16:13Z. No new critic for this section.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/teams.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/util.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/focus.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/api.js
/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/state.js
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-page.test.js
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-load-effects.test.js
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-split-checker.test.js
/Users/anthony/Projects/ai-usage-dashboard/tests/helpers/lane-planner-fresh-graph.mjs
/Users/anthony/Projects/ai-usage-dashboard/tests/fixtures/lane-planner-split
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.mjs
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.allow.json
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.manifest.json
/Users/anthony/Projects/ai-usage-dashboard/collector/lib/http-server.js
/Users/anthony/Projects/ai-usage-dashboard/tests/design-static.test.js
/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split
/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md
```

## Safety facts
- Work in a worktree: `git -C /Users/anthony/Projects/ai-usage-dashboard worktree add /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S2 -b lane/2026-09-22-lane-planner-split/S2 main`. The repository has no npm dependencies, so tests run as is in the worktree.
- Record Part A's fixture and journeys baseline from the untouched worktree before creating any new module, and commit them first; a baseline recorded after a move proves nothing.
- The collector serves `dashboard/` straight from /Users/anthony/Projects/ai-usage-dashboard, so merging to main is the release. Merge only after every check and the review pass, record the merge commit in the Build log (it is the rollback point), then restart the collector once and run the live checks. Rollback: `git revert -m 1 <merge commit>` (see the plan's "Release, rollback and caching").
- The collector froze on 2026-09-22 in an unrelated stat loop (filed separately). If http://127.0.0.1:8990 does not answer, the one restart above is allowed; do not debug the freeze in this section, and record it in the Build log if it recurs.
- No credentials are involved. Never print Claude or Codex credentials; provider diagnostics may print quota fields only. `data/` holds live local state: never commit it.
- Another chat's Mac-wide storage sweep is finishing; it does not touch this repository's worktrees or `dashboard/`.
- Gate: the plan's Build log must show Section 1 landed and the 2026-09-22T16:13Z plan revision; `git -C /Users/anthony/Projects/ai-usage-dashboard log --oneline main` must include Section 1's commits. If either is missing, stop and report.
