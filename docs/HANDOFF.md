# Handoff — resume here (updated 2026-07-16, end of fourth session)

This document is for whoever picks the project up next (a future Claude session or a
human). It is self-contained: read this + `PROGRESS.md`, and you can continue without
the original conversations. The approved plan is `PLAN.md` (master copy at
`~/.claude/plans/i-want-to-build-magical-catmull.md` — keep both in sync); endpoint
details in `DATA-SOURCES.md`; provider contracts in `collector/providers/INTERFACE.md`.

## One-paragraph summary

Phases 0-4 are BUILT: collector daemon (1), native menu bar widget (2), design system
built + synced to Claude Design (3a), the full dashboard web app (3b), and now the
**Phase 4 advisor** — session facts at ingest (tool calls / files edited / first
prompt), the rules/features/classify engine, the Sunday weekly report (which names the
week's top time frames), real `/api/sessions` + `/api/advisor` endpoints, and the
Advisor tab rendering real verdicts. Phase 4 was built in a REMOTE session (cloud
container, not the Mac): 85/86 tests pass (the 1 failure is a container-filesystem
quirk, see PROGRESS gotchas) and it was smoke-tested end-to-end in the container —
including live-classifying the container's own real Claude Code transcript — in Light
and Dark. **Pending on the Mac: restart the collector to pick up Phase 4, then
director-verify ~10 real classifications** (plan's Phase 4 verification). Also still
pending Anthony: reviewing the design components at claude.ai/design — his tweaks flow
into the live dashboard automatically (`/design/` mount). Next build work: Phase 5.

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

## Pending Anthony (no longer blocking — 3b shipped without waiting)

- **Review the design system at claude.ai/design** and give plain-English feedback.
  Apply tweaks locally in `design/`, verify via the port-8094 preview, commit, re-sync
  the changed files only. The live dashboard picks the changes up automatically on
  reload (it links the same CSS via the `/design/` mount).
- **Try the dashboard**: menu bar widget -> "Open Dashboard" (http://127.0.0.1:8990/).

## Next work, in order (from the plan)

1. **On-Mac Phase 4 verification** (director): restart the collector (launch.json entry
   `ai-usage-dashboard` or `node collector/main.js`) — it will backfill verdicts for
   every existing session and generate last week's report on startup. Open the Advisor
   tab, spot-review ~10 classifications against the actual sessions, tune thresholds in
   `collector/advisor/rules.js` (they're a data table) or weights/ladders in
   `config.json` if verdicts feel wrong. Run `npm test` on the Mac (should be 86/86
   there — two tests are container-sensitive, see PROGRESS gotchas).
2. **Phase 5 — LaunchAgents (collector + menubar login item, nvm-resolving wrapper —
   see the anthony-mac-environment skill), notifications, install.sh, and the full
   plain-English docs set** (USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE,
   TROUBLESHOOTING — required by Anthony's standing instructions; they don't exist yet
   because Phase 5 hasn't started).
3. **Phase 6 (stretch)** — Gemini provider via the plugin contract.

Phase 3b was director-verified 2026-07-15 night; Phase 4 was built and container-verified
2026-07-16 — see PROGRESS.md for exactly what shipped. Notes that matter later: the
dashboard links design CSS via the collector's `/design/` mount (design tweaks appear on
reload, no rebuild); `/api/peak-hours` + `/api/sessions` + `/api/advisor` contracts are
documented in `collector/lib/http-server.js` and `collector/lib/peak-hours.js`; the
weighted-token formula lives ONLY in `collector/lib/weighting.js` (rollups and advisor
share it); uPlot 1.6.32 is vendored in `dashboard/vendor/` (see its README.md for
re-vendoring); the hourly backfill guard is meta key `hourly_backfill_v1` (bump to force
a re-run); advisor tier thresholds are the data table in `collector/advisor/rules.js`.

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

## Verification recipe for Phase 4 (next on-Mac step)

Restart the collector, open the Advisor tab (menu bar → Open Dashboard → Advisor).
Director spot-reviews ~10 classifications: pick sessions Anthony remembers, check the
verdict, reason, and tier feel right against what the session actually was; hand-check
one savings number (weighted_used x weight-ratio, weights from config.json); confirm
the weekly report appears (it generates on restart for the completed week) and its top
time frames match the History tab's heatmap. `npm test` — 86/86 on the Mac. The
collector log line "advisor: generated weekly report for week of ..." confirms the
Sunday reporting path ran.
