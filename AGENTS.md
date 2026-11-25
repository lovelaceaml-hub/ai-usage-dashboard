# AI Usage Dashboard

## Full-suite testing requires Anthony's explicit approval (2026-10-17)

This rule applies to every agent and project, including delegated agents, CI,
release wrappers and scheduled jobs. It supersedes any older instruction below
that says to run a full suite by default.

- Run a full repository or project test suite only when Anthony's current prompt
  explicitly requests full-suite testing, or after recommending the exact suite
  and receiving his explicit approval immediately before executing it.
- Approval covers only the named project, suite and run. A generic request to
  test, verify, finish, release or deploy is not approval for a full suite.
- Keep focused checks tied to the change: selected test files or cases, syntax,
  types, lint, guards and limited smoke checks. Do not recreate a full suite by
  splitting it into several supposedly focused commands.
- Full suites must not start automatically on pushes, pull-request updates,
  merges or schedules. In workflows, use a manual dispatch and an explicit
  `full_suite_approved` input that defaults to false. Agents may set it true only
  for the current user-authorized run; a release request alone does not qualify.
- Pass this rule and the precise approved scope to every helper. Before invoking
  a script, package command, deploy hook or workflow, inspect what it runs. Report
  focused evidence and any full suite left unrun without claiming a full pass.

Anthony's local AI subscription-usage collector, web dashboard (with the Lane Planner page) and macOS menu-bar app. It runs on this Mac at http://127.0.0.1:8990 and reaches his phone through the Tailscale URL in README.md. Private repo: https://github.com/lovelaceaml-hub/ai-usage-dashboard
Current status and next steps: docs/HANDOFF.md

## Read first
- README.md
- docs/HANDOFF.md (includes the "Lane Planner module map" and "Running on this Mac" sections)
- docs/DATA-SOURCES.md (where every number comes from)
- docs/STATUS-CONTRACT.md (the status.json shape the Swift app and dashboard share)

## Check your work
- Focused provider or UI tests for every changed module. The full suite (`npm test`) only with Anthony's explicit approval for that run (see the rule at the top).
- `node --check` on changed JavaScript in collector, dashboard, scripts and tests.
- Database: `sqlite3 data/usage.db 'PRAGMA quick_check;'` must return `ok`.
- Any change to `dashboard/lane-planner/*.js`: also run `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`. Deliberate new work will show up in its report, which is fine; an unexplained report is not.
- Anything that could touch the Lane Planner page: also run `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-10-results-tab/baseline/fixed --serve .` (the bar is 7 of 7 journeys and 10 of 10 screenshots at 0 differing pixels). Read `docs/runs/2026-09-22-lane-planner-split/decisions/followup-layouts-menu-escape.md` and `docs/runs/2026-10-results-tab/decisions/lane-planner-new-baseline.md` first: they are the approved behavior changes in `scripts/check-lane-planner-split.allow.json`. The September set in `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` is kept as history only.
- Real dashboard walkthrough on desktop and a narrow phone viewport, including tab keyboard navigation and current provider values.

## Rules for this project
- Every `/api/*` route checks the Host header against the allowlist in `collector/results/api.js`. A new client on another host goes in `config.lanePlanner.allowedHosts`; never remove the check.
- Anything that leaves the Mac goes through `collector/lib/public-snapshot.js` (quota fields only). Never host or upload `/api/sessions`, `/api/results`, `data/usage.db` or the Lane Planner.
- `.github/workflows/checks.yml` is manual only. Do not add a schedule, push or PR trigger without Anthony's approval.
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
<!-- Shared revision: 3239016bd2aa0773. Generated by claude-config/scripts/shared-policy.py. -->
## Shared operating rules

When Anthony gives a standing correction, the assistant receiving it updates the owning source and verifies the published revision wherever that rule is used. Handoffs name the owning project and its current instructions. Load operational rules only in their owning project. If a session cannot load the current instructions, report the gap before relying on them.

Anthony, 2026-11-25: "Make sure your responses and your work align with how Claude does it". Codex follows this shared file and the owning project instructions for writing, progress updates, approvals, handoffs, verification and completion. Use Codex equivalents for Claude-specific tools and settings.

- Secrets (keys, tokens, passwords) never go in files, chat, logs or repos. Use the macOS Keychain or the provider's secret store.

- Run a full repository or project test suite only when Anthony's current prompt explicitly requests full-suite testing, or after recommending the exact suite and receiving his explicit approval immediately before executing it.

- Full suites must not start automatically on pushes, pull-request updates, merges or schedules. In workflows, use a manual dispatch and an explicit `full_suite_approved` input that defaults to false. Agents may set it true only for the current user-authorized run; a release request alone does not qualify.
<!-- END GENERATED SHARED INSTRUCTIONS -->
