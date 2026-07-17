# Handoff — read this first (updated 2026-07-17, end of seventh session)

> **Fastest correct picture:** this file for the briefing → `docs/PROGRESS.md` for the
> full session-by-session history and gotchas → `docs/DATA-SOURCES.md` for exactly where
> every number comes from → `collector/providers/INTERFACE.md` for the provider contract.
> `docs/PLAN.md` is the ORIGINAL build plan, kept for history only — do not treat it as
> current.

## What this project is

A Mac menu bar widget + local web dashboard showing Anthony's AI subscription usage for
**three providers: Claude ("C"), Codex ("X"), and Antigravity ("A")** — limit percentages,
reset times, per-model detail, history, alerts, and a model advisor. Collector daemon
(Node, zero deps) → `data/status.json` + `data/usage.db` → Swift menu bar app + dashboard
at http://127.0.0.1:8990 (six tabs: Overview, Claude, Codex, Antigravity, History,
Advisor). **144 tests** (`npm test`). Private GitHub: `lovelaceaml-hub/ai-usage-dashboard`.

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
  `credits`; per-window `expired`, `suspect`, `models`.
- **Config keys added**: `pollIntervals.antigravityLimitsSec` 60; `providers.antigravity`
  (enabled, staleAfterMin 30); `providers.claude.frozenAfterHours` 6;
  `providers.codex.scanHorizonHours` 48; `menubar.providerLabels.antigravity` "A".
- **Swift app rebuilt + reinstalled** (suspect "–%" + hint line in the dropdown).
- **Docs complete**: USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, TROUBLESHOOTING all
  written (2026-07-17) for a non-technical reader.

## Running on this Mac

- Collector: LaunchAgent `com.anthony.ai-usage-collector` (KeepAlive). Restart:
  `launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector`. Never run a second
  copy by hand while it's loaded.
- Menu bar: `/Applications/AI Usage.app` (login item, LaunchAgent
  `com.anthony.ai-usage-app`). Rebuild: `scripts/build-menubar.sh`, then copy to
  /Applications and relaunch.
- Claude statusline hook: configured in `~/.claude/settings.json` (Anthony approved) —
  writes `data/claude-ratelimits.json` during Claude Code sessions.

## Remaining work (in order)

1. **Phase 5 tail**: live-fire notify.js (`POST /api/test-notification`) and confirm a
   real threshold notification renders; re-verify install.sh/uninstall.sh line-by-line
   (machine-written, lightly reviewed; SETUP-GUIDE documents what they do).
2. **Antigravity credits decrement check** (see above) — then remove the UI caution.
3. When Anthony runs `claude` in Terminal: confirm claude source flips to `oauth_api`,
   suspect clears, and per-model weekly windows (seven_day_opus/sonnet) appear.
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
