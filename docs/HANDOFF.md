# Handoff — read this first (updated 2026-07-17, end of ninth session)

> **Fastest correct picture:** this file for the briefing → `docs/PROGRESS.md` for the
> full session-by-session history and gotchas → `docs/DATA-SOURCES.md` for exactly where
> every number comes from → `collector/providers/INTERFACE.md` for the provider contract.
> `docs/PLAN.md` is the ORIGINAL build plan, kept for history only — do not treat it as
> current.

## What this project is

A Mac menu bar widget + local web dashboard showing Anthony's AI subscription usage for
**three providers: Claude ("C"), Codex ("X"), and Antigravity ("A")** — limit percentages,
reset times, per-model detail, history, alerts, and a model advisor. Collector daemon
(Node, zero deps) → `data/status.json` + `data/usage.db` → Swift menu bar app (three
separate menu-bar items, one per provider, each with a ring gauge) + dashboard at
http://127.0.0.1:8990 (six tabs: Overview, Claude, Codex, Antigravity, History,
Advisor). **172 tests** (`npm test`, Swift not covered). Private GitHub:
`lovelaceaml-hub/ai-usage-dashboard`.

## Current state (all live and verified on this Mac)

- **Phases 0–4 done** (collector, menu bar, design system, dashboard, advisor).
- **Antigravity provider live** (sixth session): reads the IDE's own local language-server
  RPC (`GetUserStatus`; port+csrf discovered via ps/lsof, prefer `--app_data_dir
  antigravity-ide`) with a `state.vscdb` protobuf fallback when the IDE is closed. Two
  ~5-hour quota buckets (all Gemini models share one; Claude + GPT-OSS the other), each
  window carries `models: []` chips. `remainingFraction` = fraction REMAINING (verified
  four ways — do not re-derive). No weekly window exists; no event stream
  (collectEvents empty). Gemini provider stays DISABLED on purpose.
- **"Numbers still wrong" fixes live** (seventh session):
  - Codex: rate_limits is global but per-session files lag — now scans all rollout files
    within `scanHorizonHours` (48) and picks the newest EMBEDDED line timestamp; files
    with no rate_limits yet are skipped, never fatal; "Monthly" label for 43200-min
    windows. No 5-hour window exists for this Plus account (weekly only). Anthony's
    weekly genuinely hit 100% on 2026-07-16 (resets 2026-07-23).
  - Claude: desktop statusline payload froze at 75.0 for 28h with fabricated
    resets_at = capturedAt+3600s. Now `isFabricatedReset()` nulls fake resets;
    status-writer `detectSuspectWindows()` (frozenAfterHours 6 + local events still
    flowing) flags windows `suspect` → "–%" everywhere, excluded from menu bar % and
    alerts; per-provider `hint` tells Anthony to run `claude` once in Terminal (refreshes
    the OAuth token; we NEVER refresh it ourselves). Statusline file now MERGES buckets
    with per-bucket capturedAt — a real weekly (42%) window appeared immediately.
  - Antigravity: added `meta.credits` → "Monthly credits" dashboard section (prompt
    credits ~99% consumed). Deliberately NOT windows (would pin the menu bar and fire
    permanent alerts). **Credits semantics unverified for the g1-pro tier** — a caution
    sentence sits in the UI (provider-detail.js renderAntigravityCredits) until someone
    observes availablePromptCredits decrement after real Antigravity use; then delete it.
- **status.json additions** (all backward-compatible): per-provider `source`, `hint`,
  `credits`; per-window `expired`, `suspect`, `models`, `resetsFriendly`,
  `resetsCountdown`. Full contract now written down in `docs/STATUS-CONTRACT.md` (new
  eighth session) with a shape test (`tests/status-contract.test.js`) so a breaking
  rename fails `npm test` instead of silently breaking the Swift app.
- **Config keys added**: `pollIntervals.antigravityLimitsSec` 60; `providers.antigravity`
  (enabled, staleAfterMin 30); `providers.claude.frozenAfterHours` 6;
  `providers.claude.autoRefresh` `{enabled, intervalHours: 4, cooldownMin: 60}` (eighth
  session, kill-switch for Claude's real-time auto-refresh — see below);
  `providers.codex.scanHorizonHours` 48; `menubar.providerLabels.antigravity` "A".
- **Menu bar redesigned (ninth session, commit `8ea58e2`)**: no longer one combined
  status item — now three separate `NSStatusItem`s (Claude, Codex, Antigravity), each
  showing the provider name plus a ring gauge (green under 70%, amber 70–90%, red 90%+,
  Antigravity ring uses the Gemini pool). Left-click opens that provider's own app
  (Claude.app / ChatGPT desktop app for Codex / Antigravity.app, by bundle id);
  right-click (or Control-click) opens the detail dropdown (usage bars + reset pills,
  Open Dashboard/Refresh now/Quit). Items reorder via ⌘-drag. New
  `menubar/Sources/AIUsageMenuBar/MenuRowViews.swift` holds `ProviderCardView` (the
  right-click detail) and the `RingGauge` drawing code; `MenuBuilder.swift` now manages
  the three status items and routes clicks via `NSApp.currentEvent`.
- **Swift app rebuilt + reinstalled** (suspect "–%" + hint line in the dropdown, the
  eighth session's countdown chips, and the ninth session's per-provider ring-gauge
  redesign above).
- **Docs complete**: USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, TROUBLESHOOTING,
  DATA-SOURCES, STATUS-CONTRACT all current as of 2026-07-17 for a non-technical reader.

## Ninth session (2026-07-17): Menu-bar redesign — three ring-gauge items

The menu bar no longer shows one combined text item. It now shows three separate items
— Claude, Codex, Antigravity — each with the provider's name and a small ring gauge that
fills clockwise and colors green/amber/red as that provider nears its limit (green under
70%, amber 70–90%, red 90%+; Antigravity's ring tracks the Gemini pool). Left-click a
name to open that provider's own app; right-click (or Control-click) for the detailed
dropdown (bars + reset pills, Open Dashboard/Refresh now/Quit). ⌘-drag to reorder. See
`docs/USER-MANUAL.md` for the full plain-English description and `docs/CREATION-GUIDE.md`
for the Swift architecture (`MenuBuilder.swift` + new `MenuRowViews.swift`). Commit
`8ea58e2`. Tests remain 172/172 (Swift isn't covered by `npm test`).

## Eighth session (2026-07-17): Claude self-heals in real time; Antigravity leads with Gemini

- **Claude auto-refresh — the big one.** The dashboard no longer needs Anthony to
  manually run `claude` in Terminal to keep Claude's numbers live. A new LaunchAgent,
  `com.anthony.ai-usage-claude-refresh` (installed by `scripts/install.sh`, which now
  sets up **three** LaunchAgents total), runs `scripts/refresh-claude-auth.sh` every 4
  hours (`StartInterval`, plus `RunAtLoad`). That script runs the real `claude` CLI with
  a throwaway one-word prompt (`claude -p "ok" --model haiku`) purely to make the CLI
  refresh its own Keychain OAuth token — this app still NEVER refreshes the token
  itself, it just triggers the one tool that's allowed to. New
  `collector/lib/claude-auto-refresh.js` also kickstarts that same LaunchAgent
  immediately whenever the collector's own Claude poll hits an auth failure (capped to
  once per `cooldownMin` = 60 min so a truly revoked login can't cause a kickstart
  loop). New config `providers.claude.autoRefresh.enabled` is the kill-switch. Net
  effect: the access token (8h life) gets refreshed roughly every 4 hours automatically,
  so Claude's official numbers should now stay live with zero action from Anthony — the
  in-app `hint` text was softened to match (only suggests running `claude` by hand if
  things are still stuck after several hours, not as the routine fix anymore).
- **Antigravity now leads with Gemini** (`bucketWindows()` in `antigravity.js`): the two
  quota pools used to sort alphabetically (Claude+GPT first); now explicitly ranked so
  `gemini_bucket` always sorts first. The menu bar's "A %" figure, the Antigravity tab,
  and the Overview card all now show/lead with the Gemini pool.
- **Antigravity decode fix**: the IDE's `state.vscdb` cache format nested the quota data
  two more plain-protobuf envelope levels deep; the decoder now descends into those too,
  so the closed-IDE fallback works again.
- **Antigravity staleness fix**: a cached snapshot from a closed IDE is no longer
  wrongly flagged stale (quota only changes while the IDE runs, so an old-mtime snapshot
  is still the true current value until its reset time passes). `lastSuccessAt` now
  reflects read-time; `meta.snapshotAt` carries the file's real mtime as an honest
  "as of" caption in the menu-bar tooltip.
- **Resets are now prominent**: dashboard bars show a "Resets in 2h 15m" countdown chip;
  Overview rings' reset text is no longer muted; the menu bar's cycling title shows a
  compact per-provider countdown (`C 89% ↻2h48m`); the dropdown lists each reset on its
  own line; long countdowns format as days. New additive `status.json` fields
  `resetsFriendly` / `resetsCountdown` (precomputed, so consumers don't need their own
  date math).
- **Cleanups**: removed a duplicate `escapeAttr` helper (uses `escapeHtml`), deleted the
  dead `dashboard/tabs/gemini.js`, added `docs/STATUS-CONTRACT.md` + a shape test.
  Test count 144 → 172.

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

1. **Phase 5 tail**: live-fire notify.js (`POST /api/test-notification`) and confirm a
   real threshold notification renders; re-verify install.sh/uninstall.sh line-by-line
   (machine-written, lightly reviewed; SETUP-GUIDE documents what they do — now with a
   third LaunchAgent to check too).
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
