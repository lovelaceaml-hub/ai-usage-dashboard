# AI Usage Dashboard

Anthony's local AI subscription-usage collector, web dashboard (with the Lane Planner page) and macOS menu-bar app. It runs on this Mac at http://127.0.0.1:8990 and reaches his phone through the Tailscale URL in README.md. Private repo: https://github.com/lovelaceaml-hub/ai-usage-dashboard
Current status and next steps: docs/HANDOFF.md

## Read first
- README.md
- docs/HANDOFF.md (includes the "Lane Planner module map" and "Running on this Mac" sections)
- docs/DATA-SOURCES.md (where every number comes from)
- docs/STATUS-CONTRACT.md (the status.json shape the Swift app and dashboard share)

## Check your work
- Focused provider or UI tests for every changed module, then the full suite: `npm test`.
- `node --check` on changed JavaScript in collector, dashboard, scripts and tests.
- Database: `sqlite3 data/usage.db 'PRAGMA quick_check;'` must return `ok`.
- Any change to `dashboard/lane-planner/*.js`: also run `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`. Deliberate new work will show up in its report, which is fine; an unexplained report is not.
- Anything that could touch the Lane Planner page: also run `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-10-results-tab/baseline/fixed --serve .` (the bar is 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels). Read `docs/runs/2026-09-22-lane-planner-split/decisions/followup-layouts-menu-escape.md` and `docs/runs/2026-10-results-tab/decisions/lane-planner-new-baseline.md` first: they are the approved behavior changes in `scripts/check-lane-planner-split.allow.json`. The September set in `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` is kept as history only.
- Real dashboard walkthrough on desktop and a narrow phone viewport, including tab keyboard navigation and current provider values.

## Rules for this project
- Never re-record `docs/runs/2026-10-results-tab/baseline/fixed/` or `tests/fixtures/lane-planner-split/load-effects.json`. If they disagree with the page, the change is wrong, not the baseline. Never modify `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` either: it is the September reference, kept as history. A new reference set needs Anthony's approval and its own dated folder and decision note.
- `data/` (the live SQLite database and status files) is local application state. Never commit it.
- Never print, store or commit Claude or Codex credentials. Provider diagnostics may print only quota fields.
- The collector binds to 127.0.0.1. Phone access goes through the existing authenticated Tailscale path; do not broaden the bind address.
- Collector-only changes need a collector restart (`launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector`), not a menu-bar rebuild. Never run a second collector by hand while the LaunchAgent is loaded.
- `scripts/install.sh` replaces the LaunchAgents and the installed app. Use it only when a full reinstall is really needed.
- Unknown provider fields and expired snapshots are not usage headroom. Do not invent percentages, reset times, plan names or quota windows.
- Reset pop-ups are off on purpose (`notifyOnReset: false` in `config/config.json`). Do not re-enable them unless Anthony asks.
- Pushing to GitHub is a backup only. Nothing deploys; the app runs from this folder.
