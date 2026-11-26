# AI Usage Dashboard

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
- Database: `sqlite3 data/usage.db 'PRAGMA quick_check;'` must return `ok`.
- Any change to `dashboard/lane-planner/*.js`: also run `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`. Deliberate new work will show up in its report, which is fine; an unexplained report is not.
- Anything that could touch the Lane Planner page: also run `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-10-results-tab/baseline/fixed --serve .` (the bar is 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels). Read `docs/runs/2026-09-22-lane-planner-split/decisions/followup-layouts-menu-escape.md` and `docs/runs/2026-10-results-tab/decisions/lane-planner-new-baseline.md` first: they are the approved behavior changes in `scripts/check-lane-planner-split.allow.json`. The September set in `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` is kept as history only.
- Real dashboard walkthrough on desktop and a narrow phone viewport, including tab keyboard navigation and current provider values.

## Rules for this project
- Every `/api/*` route checks the Host header against the allowlist in `collector/results/api.js`. A new client on another host goes in `config.lanePlanner.allowedHosts`; never remove the check.
- Anything that leaves the Mac goes through `collector/lib/public-snapshot.js` (quota fields only). Never host or upload `/api/sessions`, `/api/results`, `data/usage.db` or the Lane Planner.
- `.github/workflows/checks.yml` defaults to manual dispatch. Anthony can approve other triggers.
- Never re-record `docs/runs/2026-10-results-tab/baseline/fixed/` or `tests/fixtures/lane-planner-split/load-effects.json`. If they disagree with the page, the change is wrong, not the baseline. Never modify `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` either: it is the September reference, kept as history. A new reference set needs Anthony's approval and its own dated folder and decision note.
- `data/` (the live SQLite database and status files) is local application state. Never commit it.
- Never print, store or commit Claude or Codex credentials. Provider diagnostics may print only quota fields.
- The collector binds to 127.0.0.1. Phone access goes through the existing authenticated Tailscale path; do not broaden the bind address.
- Collector-only changes need a collector restart (`launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector`), not a menu-bar rebuild. Never run a second collector by hand while the LaunchAgent is loaded.
- `scripts/install.sh` replaces the LaunchAgents and the installed app. Use it only when a full reinstall is really needed.
- Unknown provider fields and expired snapshots are not usage headroom. Do not invent percentages, reset times, plan names or quota windows.
- Reset pop-ups are off on purpose (`notifyOnReset: false` in `config/config.json`). Do not re-enable them unless Anthony asks.
- Pushing to GitHub is a backup only. Nothing deploys; the app runs from this folder.

## Provider rings stay visible (Anthony, 2026-11-17)

His words: "Yes but before, I was able to click on it and it would open up that AI program. It would show as symbols in my usage for my task menu bar so I can see it even without clicking on it"

Keep Claude, Codex, Copilot and Antigravity symbols and usage rings visible in the menu bar. A normal click opens that provider's app (Copilot opens its web app); right-click or Control-click opens the compact usage cards and details. Do not collapse the rings into a lone AI label. Preserve the corrected quota rules, existing desktop sheep and notification preferences.

Hover detail correction (Anthony, 2026-11-17), his words: "make it so that when i hover over the specific ai icon it shows the detail for thjat service"

Hovering an individual ring shows only that provider's usage, resets, freshness and any verified credit balance. Keep the four rings in one compact strip and preserve normal-click app launch and right-click details.

<!-- BEGIN GENERATED SHARED INSTRUCTIONS -->
<!-- Shared revision: 020f4b7f949f2e66. Generated by claude-config/scripts/shared-policy.py. -->
## Shared operating rules

- Anthony's direct request or plain approval is enough for the action and normal steps it covers. Proceed without a second confirmation, special wording, or a separate permission ritual. Carry that approval across turns and hand it to an eligible helper when useful. Apply this across work and personal projects, including when Anthony approves an exception to a project default.

- Treat the guidance here as defaults Anthony can adjust in ordinary language. A specific direction takes precedence over an older shared preference for that task. If an action is blocked by a tool, account permission, or provider restriction, try an available authorized route and explain the concrete obstacle if it remains.

- Handle routine choices and multi-step work independently. Ask a short question if a consequential choice remains genuinely unclear. When the scope does not already authorize an action such as irreversible deletion, spending, sending a message, changing account settings, or editing someone else's data, get a simple approval for the intended action. A direct request to do the specific action counts as approval.

When Anthony gives a standing correction, record his wording and date in the owning source and refresh relevant shared copies. Project rules belong in the project's instructions, task preferences in the relevant skill, reusable facts in memory, and universal defaults here. Identify the owning project and current instructions in handoffs. If a source is unavailable, say what could be verified and proceed with the information available where practical.

Anthony, 2026-11-25: "Make sure your responses and your work align with how Claude does it". Use the same shared defaults for writing, approvals, handoffs, and verification, with each tool's supported equivalents.

- Secrets (keys, tokens, passwords) are best handled in macOS Keychain, Apple Passwords, an approved password manager, or the provider's secret store. Keep sensitive values out of code, docs, prompts, chat, logs, and repositories by default. Pass values directly to the tool that needs them. If Anthony requests a credential operation, use an approved secure route supported by that provider.

- Prefer focused checks tied to the change. A direct request for a full suite or a simple approval of a proposed full run is sufficient for that run. Carry the approval forward. Ask about the suite if the request is genuinely ambiguous and the choice matters.

- Prefer manual full-suite runs, with workflow defaults set to off. Anthony can approve a specific run, an eligible helper, or a change to that default. Inspect the commands and report which checks ran. Use Haiku, Luna, or Gemini Hydrogen medium as the default helper choices for approved full-suite work.
<!-- END GENERATED SHARED INSTRUCTIONS -->
