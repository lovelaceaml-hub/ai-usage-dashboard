# AI Usage Dashboard

Shared defaults: `~/.claude/INSTRUCTIONS.md`

Anthony's local AI subscription-usage collector, web dashboard (with the Lane Planner page) and macOS menu-bar app. It runs on this Mac at http://127.0.0.1:8990 and reaches his phone through the Tailscale URL in README.md. Private repo: https://github.com/lovelaceaml-hub/ai-usage-dashboard
Current status and next steps: docs/HANDOFF.md

## Read first
- README.md
- docs/HANDOFF.md (includes the "Lane Planner module map" and "Running on this Mac" sections)
- docs/DATA-SOURCES.md (where every number comes from)
- docs/STATUS-CONTRACT.md (the status.json shape the Swift app and dashboard share)

## Check your work
- Prefer focused provider or UI checks for changed modules. A direct request or simple approval covers a full run of `npm test`.
- `node --check` on changed JavaScript in collector, dashboard, scripts and tests.
- For a relevant database change, use `sqlite3 data/usage.db 'PRAGMA quick_check;'` and report its result.
- For changes to `dashboard/lane-planner/*.js`, consider `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`. Deliberate new work will show up in its report, which is fine; an unexplained report is not.
- For Lane Planner changes, consider `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-10-results-tab/baseline/fixed --serve .` (the bar is 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels). Read `docs/runs/2026-09-22-lane-planner-split/decisions/followup-layouts-menu-escape.md` and `docs/runs/2026-10-results-tab/decisions/lane-planner-new-baseline.md` first: they are the approved behavior changes in `scripts/check-lane-planner-split.allow.json`. Use the September set as historical reference.
- Real dashboard walkthrough on desktop and a narrow phone viewport, including tab keyboard navigation and current provider values.

## Project defaults
- `.github/workflows/checks.yml` defaults to manual dispatch. Anthony can approve other triggers.
- Prefer preserving dated screenshots and fixtures. Anthony’s request or approval covers updating a reference set. Record the change with its date and reason.
- For collector changes, consider restarting the existing LaunchAgent so it loads the update.
- `scripts/install.sh` replaces the LaunchAgents and installed app. It is useful for a reinstall.
- Unknown provider fields and expired snapshots are not usage headroom; report only verified percentages, reset times, plan names, and quota windows.
- Reset pop-ups default to off in `config/config.json`. Follow Anthony’s requested preference.
- Pushing to GitHub is a backup only. Nothing deploys; the app runs from this folder.

## Provider rings stay visible (Anthony, 2026-11-17)

His words: "Yes but before, I was able to click on it and it would open up that AI program. It would show as symbols in my usage for my task menu bar so I can see it even without clicking on it"

Keep Claude, Codex, Copilot and Antigravity symbols and usage rings visible in the menu bar. A normal click opens that provider's app (Copilot opens its web app); right-click or Control-click opens the compact usage cards and details. Keep the four rings visible individually rather than collapsing them into a lone AI label. Preserve the corrected quota rules, existing desktop sheep and notification preferences.

Hover detail correction (Anthony, 2026-11-17), his words: "make it so that when i hover over the specific ai icon it shows the detail for thjat service"

Hovering an individual ring shows only that provider's usage, resets, freshness and any verified credit balance. Keep the four rings in one compact strip and preserve normal-click app launch and right-click details.
