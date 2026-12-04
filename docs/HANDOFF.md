# Handoff: read this first (updated 2026-10-06, Sol 6.1 is the current Sol)

## November 23, 2026: live Antigravity quota restored

Antigravity 2.34 stopped exposing the process argument used by the collector's older
desktop integration. The collector now falls back to the signed-in Antigravity CLI's
documented quota panel and status line, with a five-minute refresh interval. It reads only
the four account quota buckets and the plan, uses temporary session preferences, and
submits the built-in command only after the CLI identifies it as a quota command.
Weekly usage from this source appears as unattributed when it moves.

The existing collector returned all four live windows at startup and refreshed them again
automatically five minutes later. The Gemini windows showed 4% used for five hours and 27%
used for the week. The dashboard displayed all four windows at desktop and phone widths.
The menu bar app consumes the same status file and required no rebuild. The 64 focused
tests passed and the database quick check returned ok.

## November 17, 2026: hover details per service

Anthony requested details for the specific icon under the pointer. Each ring now has its own native AppKit tooltip rectangle, sharing the existing click boundaries and centered image inset. Hover text contains only that provider's current usage windows, resets and source freshness, plus verified current-month Copilot credit consumption and balance. Expired, stale, suspect or refused windows remain unavailable.

The whole-strip tooltip is removed. Tooltip text owners are retained because AppKit holds owners weakly. Regions are installed after status-button layout and refreshed with the existing status refresh, with no new watcher, mouse polling, popup alerts or app launches. Normal click and right-click handling are unchanged. Focused native fixtures cover all four hover targets, text ownership across refresh, provider isolation and unavailable credit/usage data. The manual cloud toolbar workflow compiles the new helper with those selected fixtures.

Implementation follows [Apple's tooltip-region API](https://developer.apple.com/documentation/appkit/nsview/addtooltip(_:owner:userdata:)). Copilot Luna returned no findings. [Cloud attempt 44162874914](https://github.com/lovelaceaml-hub/ai-usage-dashboard/actions/runs/44162874914) was blocked before starting by the existing Actions budget; no budget or account setting was changed. The focused native quota, card, click-target and hover fixtures passed locally, including owner refresh, isolation, stale data and expired credits. The signed arm64 app compiled and was installed with a matching binary hash. Only this app was replaced, with its previous bundle kept for rollback. The database quick_check returned ok, and the collector was not restarted. No full suite ran.

Local fallback ran at nice 19 and background task priority, starting with load 9.44. The build script now caps Swift build workers at two by default (`AI_USAGE_BUILD_JOBS` can override). macOS 27.2 rejected the first background launch with a managed launch-constraint signature mismatch. Refreshing only the existing `com.anthony.ai-usage-app` job with bootout/bootstrap of its unchanged plist resolved this; code-signing protections remain enabled. Both app and collector are running. Native menu inspection remains unavailable through the Mac UI tool; behavior is covered by the focused AppKit fixtures.

## November 17, 2026: restore visible rings and direct app clicks

Anthony confirmed the four-card menu works after restart, then requested the old always-visible symbols and click-to-open behavior. This supersedes the earlier lone AI indicator design. The menu bar now keeps four compact lettered usage rings in the order C (Claude), X (Codex), P (Copilot), A (Antigravity). Normal click opens the matching app. Copilot opens https://github.com/copilot because no Copilot desktop app is installed. Right-click or Control-click retains the four compact cards, details, refresh and dashboard access. Keyboard or accessibility activation also opens the detail menu.

The rings use the corrected current quota selection. Missing, expired, suspect, stale or refused readings stay unknown, with a gray ring. The existing pets, notifications, database and Lane Planner are preserved. Click targets account for AppKit's centered image inset, with focused four-provider hit-target fixtures. [Cloud build 44159818714](https://github.com/lovelaceaml-hub/ai-usage-dashboard/actions/runs/44159818714) passed all 80 selected Node checks, the Swift quota/card/hit-target fixtures and the arm64 build. That exact signed binary is installed and running under the existing app LaunchAgent. The collector remains healthy without a restart. Database quick_check returned ok. The full reinstall script and full suite were not run. Previous app bundles are preserved in the chat work folder for rollback.

Copilot Luna reviewed the restoration. Its finding, a missing Claude sign-in action, was fixed in Claude details before the final cloud build. All three native app bundle targets resolve to installed apps; Copilot opens its supported web app. A bounded Hydrogen readiness check returned AGY_READY with SUCCESS after restart. This verifies current sign-in and model access, not remaining quota. Expired Antigravity readings remain unknown. Native UI automation is still unable to inspect the background menu; the user confirmed the preceding four-card menu works, and the new ring layout and click targets passed focused native fixtures.

Post-restart checks before the ring restoration: app and collector both returned automatically; authorized Copilot billing showed about 5,718 of 7,000 credits remaining, reset November 30 at 4 PM Pacific. Desktop and 390-point phone dashboard checks passed, with four cards, no horizontal overflow and functional tab arrow/Home keys. Antigravity's cached expired readings correctly rendered as unknown. The user confirmed the native menu and detail navigation worked. Native automated inspection still times out for this background app.

## Restart checkpoint, November 16, 2026

Anthony requested a stopping point before restarting the laptop. Local work has stopped. The running app and collector are healthy, with authorized Copilot billing and the four-provider dashboard live. Source changes through `6397d05` are pushed. [Cloud toolbar build 43992013109](https://github.com/lovelaceaml-hub/ai-usage-dashboard/actions/runs/43992013109) passed, including focused checks and the arm64 build. No full suite ran.

Final local native fixtures passed for quota safety, decoding compatibility, multi-pool selection, monthly reset date wording, 340-point compact-card bounds, accessible labels and stale states. The latest built app differs from the installed app only by the final distant-reset date wording correction. Install that final build and relaunch only AI Usage after the laptop is back. Do not run the full reinstall script. Original rollback app remains in the chat work folder noted below. Native menu visual and keyboard walkthrough remains unverified because the Mac UI tool timed out for the background app. Dashboard desktop, narrow layout and keyboard checks passed.

Resume from this checkpoint, verify the live app/collector after restart, replace the app with the final local or successful cloud build, and complete native interaction verification if the UI tool permits. Preserve the database, desktop sheep, notification settings and unrelated changes. Shared routing now uses Hydrogen medium routinely, Argon for harder work and Flash as fallback, with Copilot first for low-plan overflow. Standalone Gemini CLI is removed.

## Running on this Mac

- Collector: LaunchAgent `com.anthony.ai-usage-collector` (KeepAlive). Restart:
  `launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector`. Never run a second
  copy by hand while it's loaded.
- Menu bar: `/Applications/AI Usage.app` (login item, LaunchAgent
  `com.anthony.ai-usage-app`). Rebuild: `scripts/build-menubar.sh`, then copy to
  /Applications and relaunch.
- Claude statusline hook: configured in `~/.claude/settings.json` (Anthony approved) —
  writes `data/claude-ratelimits.json` during Claude Code sessions.
- Claude auto-refresh: LaunchAgent `com.anthony.ai-usage-claude-refresh` (StartInterval
  4h + RunAtLoad), runs `scripts/refresh-claude-auth.sh`. Restart/test the same way:
  `launchctl kickstart -k gui/$UID/com.anthony.ai-usage-claude-refresh`. Its own log is
  `data/claude-refresh.log`. This one is new this session — re-run `scripts/install.sh`
  if it isn't showing up yet in `~/Library/LaunchAgents/`.

## Remaining work (in order)

1. **Phase 5 tail**: re-verify install.sh/uninstall.sh line-by-line (machine-written,
   lightly reviewed; SETUP-GUIDE documents what they do — now with a third LaunchAgent to
   check too). *(Notification scope changed July 30, 2026: Anthony wants ONLY "limit has
   reset" pings, for Claude's 5-hour + weekly and Codex's weekly, on every rollover.
   `notifyOnThreshold: false`, `resetPingMode: "every"`,
   `resetPingProviders: ["claude","codex"]`. New per-window state table
   `reset_arm_window` — see PROGRESS.md for why the old `reset_arm` couldn't do this and
   why reset instants must be compared with a tolerance. Delivery moved off `osascript`
   (which macOS attributes to Script Editor) onto the menu-bar app via
   `notify-queue.json` + `NotificationBridge.swift`; this REQUIRES the bundle be
   registered with `lsregister`, now a step in `install.sh`. Verified end to end against
   the running collector. `POST /api/test-notification` is still unwired
   (`http-server.js:556` as of 2026-11-03, no `hooks.onTestNotification`) — use
   `scripts/send-test-notification.js` instead, or wire the hook to call it.)*
2. **Confirm the Claude auto-refresh LaunchAgent actually fires and works** on a real
   schedule over the next several hours/days: check `data/claude-refresh.log` shows
   periodic "still fresh" / "refresh completed" lines, and confirm Claude's official
   numbers (`oauth_api` source, not the statusline fallback) stay live without Anthony
   ever running `claude` by hand.
3. **Antigravity credits decrement check** (see above) — then remove the UI caution.
4. Optional/stretch: enable + verify the Gemini provider (deprioritized — Antigravity
   covers the Google side); design-review tweaks via claude.ai/design (project id
   2ea8dcef-8541-474f-9730-efb07ceb4aae).

## Rules that keep biting (do not relearn)

- ONE AI per project folder. If files change unexpectedly: `pgrep -fl code_mode_host`
  AND check the commit's Co-Authored-By — our own subagents have committed mid-session
  before (tell subagents "do NOT commit").
- Never refresh Claude's Keychain OAuth token; never log Antigravity's csrf token; read
  ONLY the userStatus key from state.vscdb (it holds refresh tokens under other keys).
- `utilization` comes only from a provider's own source — never computed from local
  token sums. Local sums are always labeled "measured locally".
- rollups.js uses raw NUL map-key separators — grep needs `-a`.
- macOS Python lacks SSL certs (use node); `node --input-type=module -e` for top-level
  await; Browser pane can half-black screenshots mid-scroll and ignores hash-only
  navigate() (set location.hash via javascript_tool).
- Subagent delegation: Opus = engines/Swift, Sonnet = providers/UI/docs, Haiku =
  tests/notify; the director (Fable) reviews everything, runs all verification, and does
  all config/settings/commit actions.

## Historical log

Older session logs and historical release notes were archived to [docs/archive/HANDOFF-archive.md](archive/HANDOFF-archive.md).
