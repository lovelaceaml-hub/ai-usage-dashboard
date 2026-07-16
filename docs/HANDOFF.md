# Handoff — resume here (updated 2026-07-16, end of fourth session)

> **Phase 4 (advisor) is DONE.** Read PROGRESS.md first — especially the note about
> Codex (ChatGPT) having worked on this repo in parallel and what was kept/reverted.
> The collector now runs under a launchd LaunchAgent (KeepAlive) — restart it with
> `launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector`, NOT by hand.
> Next work: finish Phase 5 (verify notifications + install scripts, heartbeats, and
> write USER-MANUAL / SETUP-GUIDE / CREATION-GUIDE / TROUBLESHOOTING), then Phase 6
> (verify + enable the Gemini provider, currently disabled in config).

This document is for whoever picks the project up next (a future Claude session or a
human). It is self-contained: read this + `PROGRESS.md`, and you can continue without
the original conversations. The approved plan is `PLAN.md` (master copy at
`~/.claude/plans/i-want-to-build-magical-catmull.md` — keep both in sync); endpoint
details in `DATA-SOURCES.md`; provider contracts in `collector/providers/INTERFACE.md`.

## One-paragraph summary

Phases 0-3b are DONE and live: collector daemon (1), native menu bar widget (2), design
system built + synced to Claude Design (3a), and now the full dashboard web app (3b) —
five tabs at http://127.0.0.1:8990/ (open it from the menu bar), including the
peak-hours heatmap fed by the new `hourly_rollups` table and `/api/peak-hours`. All
director-verified on real data in light and dark (53/53 tests; SQL hand-check matched
the API). **Still pending Anthony: reviewing the design components at claude.ai/design**
— his tweaks now flow into the live dashboard automatically because it links the design
CSS directly (`/design/` mount). Next build work: Phase 4, the advisor engine.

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

1. **Phase 4 — advisor** (`collector/advisor/`, spec in PLAN.md): features/rules/classify
   engine (Opus), replace the `/api/sessions` + `/api/advisor` 501 stubs, swap the Advisor
   tab's placeholder (`dashboard/tabs/advisor.js`) for real data (Sonnet), Sunday weekly
   report — which should also name the top time frames from `/api/peak-hours`.
2. **Phase 5 — LaunchAgents (collector + menubar login item, nvm-resolving wrapper —
   see the anthony-mac-environment skill), notifications, install.sh, and the full
   plain-English docs set** (USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE,
   TROUBLESHOOTING — required by Anthony's standing instructions; they don't exist yet
   because Phase 5 hasn't started).
3. **Phase 6 (stretch)** — Gemini provider via the plugin contract.

Phase 3b was completed and director-verified 2026-07-15 night — see PROGRESS.md for
what shipped and how it was verified. Notes that matter later: the dashboard links
design CSS via the collector's `/design/` mount (design tweaks appear on reload, no
rebuild); `/api/peak-hours` contract is documented in `collector/lib/http-server.js`;
uPlot 1.6.32 is vendored in `dashboard/vendor/` (see its README.md for re-vendoring);
the hourly backfill guard is meta key `hourly_backfill_v1` (bump to force a re-run).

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
