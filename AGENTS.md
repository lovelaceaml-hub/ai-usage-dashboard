# AI Usage Dashboard project contract

## Orientation

This is Anthony's local AI subscription-usage collector, web dashboard, and macOS menu-bar app. It runs on `http://127.0.0.1:8990` and is available to Anthony's phone through the documented Tailscale URL. Read `README.md`, `docs/HANDOFF.md`, and the active plan before changing it.

## Active plan and Build log

The active plan is `docs/PLAN-2026-08-USAGE-ACCURACY-REVIEW.md`; its `## Build log` is the cross-runtime source of truth for this review and repair.

A second active plan, `/Users/anthony/Projects/docs/PLAN-lane-planner.md`, is building the Lane Planner page in this same repository (`dashboard/lane-planner/`, a server-side write endpoint, and this lane's documentation). Its own `## Build log` and record tree at `/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/` are the source of truth for that work.

A third plan, `docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md` (drafted 2026-09-22), split `dashboard/lane-planner/app.js` into focused modules as pure code motion with no change to the page's look or behavior. **It is complete: all six sections landed on 2026-09-22, and the freeze on `dashboard/lane-planner/*.js` is lifted.** Ordinary work on those files needs no coordinator agreement now. Its `## Build log` remains the source of truth for what moved where, and the rollback table at the end of that log lists every section's merge commit in revert order. The shipped module map, with each module's real imports and exports, is in `docs/HANDOFF.md` ("Lane Planner module map") and summarised in `README.md`.

Two things to keep in mind when you change these modules. First, run `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json` alongside `npm test`: it proves every one of the 157 baseline statements still exists exactly once in its assigned module, and it is the cheapest way to catch an accidental behavior change. Deliberate new work will make it report the change, which is fine; an unexplained report is not. Second, one approved exception landed during the split (2026-09-22, Anthony lifting the freeze himself): Escape closes the Layouts menu, recorded in that Build log and in `docs/runs/2026-09-22-lane-planner-split/decisions/followup-layouts-menu-escape.md`. It is the only non-motion entry in `scripts/check-lane-planner-split.allow.json`; it moved the journeys baseline and the load-effects fixture, so read that record before running the split's parity tools. Splitting `board.js` further is now filed as its own plan, `docs/PLAN-2026-09-BOARD-JS-SPLIT.md` (drafted 2026-09-22, **not started**, awaiting Anthony's runner choice and a Lane 0 critique). It imposes no freeze until it starts; when it does, its own Build log becomes the source of truth for `dashboard/lane-planner/board.js`.

## Verification

- Focused provider or UI tests for every changed module.
- Full suite: `npm test`.
- JavaScript syntax check for collector, dashboard, scripts, and tests.
- Database: `sqlite3 data/usage.db 'PRAGMA quick_check;'` must return `ok`.
- Real dashboard walkthrough on desktop and a narrow phone viewport, including tab keyboard navigation and current provider values.

## Traps and boundaries

- The live SQLite database and status files under `data/` are local application state, not source; never commit them.
- Never print, store, or commit Claude/Codex credentials. Provider diagnostics may print only quota fields.
- The collector binds to loopback. Phone access is provided by the existing authenticated Tailscale path; do not broaden the bind address.
- `scripts/install.sh` replaces LaunchAgents and the installed app. Use it only when a full reinstall is actually required; collector-only parser changes need a collector restart, not a menu-bar rebuild.
- Unknown provider fields and expired snapshots are not usage headroom. Do not invent percentages, reset times, plan names, or quota windows.
- Reset pop-ups are intentionally disabled in `config/config.json`; do not re-enable them without Anthony's request.
- The existing private GitHub remote is the authorized source backup. Confirm visibility before pushing; no source push deploys this local-only app.
