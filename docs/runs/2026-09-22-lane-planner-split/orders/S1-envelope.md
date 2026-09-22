# Section 1 kickoff envelope

Setup: frontier · high (fallback: balanced · high) · Lane: Claude, Opus 5 · high writes (Anthony's override, 2026-09-22) · Agents: none · Review: controller = Sonnet 5 · high, read-only (routing row for Claude-written diffs is gpt-5.6-terra; Codex primary is at 90 percent, so the row's alternate) · Hygiene: Haiku 4.5 · low sweep before the review

## Execution envelope
- Project / unit: Lane Planner app.js split (September 2026), Section 1: Safety net before any code moves
- Lane: Claude (Opus 5 · high writes; switched from the Codex lane by Anthony's explicit choice, recorded in the Build log)
- Read first: /Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md (including its Build log); /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/INDEX.md; /Users/anthony/Projects/ai-usage-dashboard/AGENTS.md
- In scope: (1) tests/lane-planner-page.test.js: every assertion that reads app.js source text reads the concatenation of all dashboard/lane-planner/*.js files instead, same patterns, nothing weakened; the node --check and no-dash tests cover every dashboard/lane-planner/*.js file; the serving test that expects /lane-planner/app.js stays. (2) New scripts/check-lane-planner-split.mjs with the behavior described in the plan, a small setter-substitution allowlist file beside it, and a behavior test with fixtures. (3) Ten baseline screenshots of http://127.0.0.1:8990/lane-planner (desktop and 375 px phone width; empty board, preset loaded, layouts menu open, write dialog open, team chart) saved in /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/baseline/. (4) Build log entry and lanes/S1.md record.
- Protected / out of scope: dashboard/lane-planner/*.js, index.html, style.css, team-chart.css (no code moves in Section 1); collector/, config/, data/ (live local state, never commit); scripts/install.sh and every LaunchAgent; other plans' files; Sections 2 to 6.
- Acceptance: node --test tests/lane-planner-*.test.js passes with at least 470 tests; npm test passes with at least 776; the checker's self-test passes; APP_JS_PATH is read only by the file-exists and node-check tests; ten screenshots exist; no em or en dash in any changed file.
- Verify: from the worktree, `node --test tests/lane-planner-*.test.js`, `npm test`, `for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done`, `node --test tests/<checker test file>`, `git diff --stat main -- dashboard/lane-planner/` (must be empty).
- Completion output: Build log facts (baseline confirmed or re-recorded, what shipped, test counts, deviations, setup-line accuracy), changed files, verification evidence, review result, commit and push status, limitations, and the Section 2 handoff with its copy box.
- Record file: docs/runs/2026-09-22-lane-planner-split/lanes/S1.md
- Board: pending
- Critique: Lane 0, gpt-5.6-sol · high read-only via the steps skill's plan-review command (fallback Sonnet 5 · high if Codex primary is at 95 percent or more), launched alongside this section, never blocking it; findings to docs/runs/2026-09-22-lane-planner-split/research/L0-critique.md.

```allowlist
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-page.test.js
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.mjs
/Users/anthony/Projects/ai-usage-dashboard/scripts/check-lane-planner-split.allow.json
/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-split-checker.test.js
/Users/anthony/Projects/ai-usage-dashboard/tests/fixtures/lane-planner-split
/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split
/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md
```

## Safety facts
- Work in a worktree: `git -C /Users/anthony/Projects/ai-usage-dashboard worktree add /Users/anthony/.claude/worktrees/2026-09-22-lane-planner-split/S1 -b lane/2026-09-22-lane-planner-split/S1 main`. The worktree has no node_modules; the repo has no npm dependencies, so tests run as is.
- The collector serves dashboard/ straight from /Users/anthony/Projects/ai-usage-dashboard, so merging to main is the release. Section 1 changes no page file, so its merge is safe once checks and review pass. Screenshots are taken of the live page, which is still the baseline.
- No credentials are involved. Never print Claude or Codex credentials; provider diagnostics may print quota fields only. data/ holds live local state: never commit it.
- Gate: the plan's Build log must show the plan approved and Section 1 not yet started. If it shows otherwise, stop and report.
