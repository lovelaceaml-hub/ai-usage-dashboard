# Handoff — resume here (written 2026-07-15, end of second session)

This document is for whoever picks the project up next (a future Claude session or a
human). It is self-contained: read this + `PROGRESS.md`, and you can continue without
the original conversations. The approved plan is `PLAN.md` (master copy at
`~/.claude/plans/i-want-to-build-magical-catmull.md` — keep both in sync); endpoint
details in `DATA-SOURCES.md`; provider contracts in `collector/providers/INTERFACE.md`.

## One-paragraph summary

The collector daemon (Phase 1) and native menu bar widget (Phase 2) are LIVE on
Anthony's Mac. The design system (Phase 3a) is now COMPLETE: all 11 components +
gallery, director-reviewed in light and dark, committed, and synced to Anthony's Claude
Design project. **The project is blocked on exactly one thing: Anthony reviewing the
components at claude.ai/design.** Once he approves (or after his tweak requests are
applied and re-synced), build Phase 3b — the dashboard web app.

## Current state of the Mac (verify before doing anything)

| Thing | Expected state | How to check / fix |
|---|---|---|
| Collector daemon | Running (it has survived session pauses before) | `curl -s http://127.0.0.1:8990/api/status` — fresh `generatedAt` means alive. If dead: `cd ~/Projects/ai-usage-dashboard && node collector/main.js` in the background (no LaunchAgent until Phase 5). |
| Menu bar widget | "C NN% · X NN%" visible in the menu bar | If it shows "AI –", the collector is stale/dead — fix collector first, then `open "build/AI Usage.app"` if needed. |
| Claude % stale? | Normal between Claude Code sessions | The statusline hook only writes during sessions and the Keychain token expires hourly. Self-heals; not a bug. NEVER refresh the OAuth token ourselves. |
| Design preview server | Not running (start on demand) | `launch.json` entry `ai-usage-design` (port 8094) serves `design/` for visual review. |

## What was accomplished in session 2 (2026-07-15 evening)

1. **Peak-hours feature added to the plan** (Anthony's request). Two parts:
   - *Personal* peak hours: `hourly_rollups` table + `/api/peak-hours` + a 7×24
     day-of-week × hour heatmap on the History tab + plain-English "top time frames"
     summary + Sunday-report mention. Data/API/UI land in Phase 3b/4.
   - *Provider* peak hours (Anthony's clarified intent — "Claude's busy hours that make
     tokens cost more"): **researched and settled — do not re-research.** Anthropic
     throttled Pro/Max quotas during weekday peak windows (~5–11 AM PT, up to half) but
     REMOVED that entirely on 2026-05-06. No time-of-day multiplier exists today. The
     plan adds an empty `providerPeakWindows` map to `config.json` so the heatmap can
     shade provider windows with a config-only change if throttling ever returns, and
     the heatmap fine print states the May-2026 fact.
2. **Design system finished** (advisor-card, alert-banner, tabs, chart-theme,
   peak-hours-heatmap + `design/index.html` gallery). Two pre-existing dark-mode bugs
   fixed in `tokens.css` (chart-* aliases re-declared per theme block; `[data-theme]`
   subtrees re-resolve `color`). No new tokens were needed — the heatmap uses the
   existing `--chart-seq-*` ramp via `color-mix()`.
3. **Synced to Claude Design**: project "AI Usage Dashboard", projectId
   `2ea8dcef-8541-474f-9730-efb07ceb4aae`, all 24 files (paths relative to `design/`
   so relative CSS links resolve). Future syncs: DesignSync `list_files` →
   `finalize_plan` (localDir = the `design/` folder) → `write_files`, incrementally.
4. Plan copied into `docs/PLAN.md`; `README.md`, `PROGRESS.md`, and session memory
   updated; everything committed and pushed.

## Pending Anthony (the only blockers)

- **Review the design system at claude.ai/design** and give plain-English feedback.
  Apply tweaks locally in `design/`, verify via the port-8094 preview, commit, re-sync
  the changed files only, repeat until he's happy. Then start 3b.

## Next work, in order (from the plan)

1. **Phase 3b — dashboard**: buildless static web app in `dashboard/` (vanilla JS +
   vendored uPlot), served by the collector; tabs Overview / Claude / Codex / History /
   Advisor; consumes `design/tokens.css` + the component CSS so app and design system
   can't drift. Includes: `hourly_rollups` table + backfill from `usage_events`,
   `/api/peak-hours?days=` (7×24 grid + ranked top time frames, America/Los_Angeles
   hours), History-tab heatmap + summary card, `providerPeakWindows` config hook,
   replacing the 501 stubs in `collector/lib/http-server.js` (`/api/sessions`,
   `/api/advisor` stay stubbed until Phase 4). Builder: Sonnet; hourly_rollups engine
   work could go to Opus. Load the `dataviz` skill before chart code.
2. **Phase 4 — advisor** (`collector/advisor/`, spec in PLAN.md) + Advisor tab + weekly
   report (which should also name the top time frames).
3. **Phase 5 — LaunchAgents (collector + menubar login item, nvm-resolving wrapper —
   see the anthony-mac-environment skill), notifications, install.sh, and the full
   plain-English docs set** (USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE,
   TROUBLESHOOTING — required by Anthony's standing instructions; they don't exist yet
   because Phase 5 hasn't started).
4. **Phase 6 (stretch)** — Gemini provider via the plugin contract.

## Conventions and gotchas (hard-won — don't relearn)

- **Design**: every `preview.html` starts with `<!-- @dsCard group="..." -->` on line 1;
  colors/spacing/type from `tokens.css` only (no raw hex in component CSS); no emoji
  anywhere in UI; no JavaScript in components (the gallery's theme toggle is the one
  allowed script). Verify both themes — dark bugs have bitten twice.
- **Data display rule**: API/rollout utilization is the authoritative limit % everywhere;
  locally-summed tokens are labeled "measured locally".
- **Mac quirks**: macOS Python lacks SSL certs (use `node` for HTTPS tests); `node -e`
  with require + top-level await fails (use `node --input-type=module -e`); statusline
  payload uses `used_percentage` + epoch-second `resets_at` and may omit windows;
  edits to `~/.claude/settings.json` and `security dump-keychain` are classifier-gated —
  get Anthony's OK (the statusLine entry is already in place, approved).
- **Subagents**: builder agents stalled mid-run twice on this project. If a background
  agent stalls, check what's actually on disk first, then RESUME it via SendMessage
  (it keeps its context) rather than respawning. Delegation map: Opus = engines/Swift,
  Sonnet = providers/UI/docs, Haiku = tests/notify.js; director (Fable) reviews
  everything, runs verifications, and personally does DesignSync/settings/git actions.
- **Git**: private repo `lovelaceaml-hub/ai-usage-dashboard`; plain-English commit
  messages; commit + push at every milestone (Anthony never runs git himself).

## Verification recipe for Phase 3b (when done)

Anthony clicks "Open Dashboard" (menu bar) → browses real data in the approved look;
director cross-checks the displayed limit % against Claude Code's own /usage and Codex's
display, and spot-checks the peak-hours grid against a hand-run SQL aggregation over
`usage_events`. Run `npm test` (41 tests must stay green; add fixture tests for
hourly_rollups and /api/peak-hours).
