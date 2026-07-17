# AI Usage Dashboard + Menu Bar Widget — Final Plan

> **HISTORICAL DOCUMENT — the original approved build plan, now superseded.** Everything
> through Phase 4 shipped, plus work this plan never covered (the Antigravity provider,
> the "wrong numbers" honesty fixes). Details inside are frozen as they were written —
> do NOT treat them as current. For live status always read
> `~/Projects/ai-usage-dashboard/docs/PROGRESS.md`; for a session-start briefing read
> `docs/HANDOFF.md`.

## Context
Anthony wants one place on his Mac showing everything about his AI subscription usage:
limit percentages, the current 5-hour session, the weekly window, all reset times/dates,
per-model detail (Claude Fable/Opus/Sonnet/Haiku; Codex Sol/Terra/Luna/mini models — each
OpenAI model tracked individually, verified recorded per-turn in his session files),
per-project breakdown, history
kept forever with charts, **peak-hours analysis** (which times of day and days of the week
burn the most tokens — added by Anthony on resume, 2026-07-15), warnings before hitting
limits, and a "model advisor" that says when a cheaper model would have done the job. From the interview: **both** a menu bar
widget and a full dashboard; sources = **Claude Code (Max) + Codex CLI (Plus)**;
Gemini/Antigravity = stretch phase; ChatGPT-web descoped (no viable data source and he
doesn't need it). The UI is designed through the **Claude Design tool** (claude.ai/design):
a design-system project is created first, Anthony previews/approves the components there,
and the dashboard is built from — and kept in sync with — that design system.
Implementation is delegated to Opus/Sonnet/Haiku subagents; the director
(Fable) reviews and verifies every phase.

New project: `~/Projects/ai-usage-dashboard` (git init + private GitHub repo
`lovelaceaml-hub/ai-usage-dashboard` day one).

## Verified data sources (confirmed live on this Mac by research agents)
- **Claude live limits (authoritative %)**: `GET https://api.anthropic.com/api/oauth/usage`
  with headers `Authorization: Bearer <token>`, `anthropic-beta: oauth-2025-04-20`, and
  `User-Agent: claude-code/<ver>` (mandatory or 429). Returns `five_hour`, `seven_day`,
  `seven_day_opus`, `seven_day_sonnet` → `{utilization 0-100, resets_at ISO}` + `extra_usage`.
  Covers the whole shared pool (claude.ai web/mobile + Claude Code). Poll ≥180s apart.
  Token: Keychain item `Claude Code-credentials` (`security find-generic-password -s ... -w`)
  → `claudeAiOauth.accessToken`, ~1h expiry. **Never refresh the token ourselves** (rotation
  could log Claude Code out) — mark stale and wait; it self-heals when Anthony uses Claude.
- **Claude token detail**: `~/.claude/projects/<slug>/<uuid>.jsonl` (+ `<uuid>/subagents/agent-*.jsonl`).
  `type:"assistant"` lines carry `model`, `timestamp`, `requestId`, `message.usage`
  (input/output, cache_creation/cache_read, ephemeral 1h/5m, server_tool_use). Dedupe by
  requestId, last line wins; tolerate unknown fields (live data already has extras).
- **Codex live limits (no network needed)**: newest `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`,
  last `payload.type:"token_count"` with non-null `rate_limits` → `primary/secondary`
  `{used_percent, window_minutes (299≈5h, 10079/10080=weekly), resets_at epoch-sec}` +
  `plan_type` + cumulative token usage + context window. Live check: primary=weekly 56%,
  secondary=null → UI must handle a single window. Optional freshness fallback:
  `chatgpt.com/backend-api/wham/usage` with `~/.codex/auth.json` tokens (config-flagged).
- **Codex per-model attribution (verified live)**: rollout files record the active model per
  turn — `turn_context.payload.model` (e.g. `gpt-5.6-sol`) and `thread_settings_applied`
  events on mid-session model switches. `codex.collectEvents` streams each file tracking the
  latest turn_context model and attributes every token_count delta to it → full breakdown
  across Sol/Terra/Luna/mini/etc., same as Claude's. Also present: `sub_agent_activity`
  events (flag as subagent work) and `session_meta.cwd` (per-project attribution for Codex too).
- **Gemini (stretch)**: `cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` with
  `~/.gemini/oauth_creds.json` OAuth → per-model `remainingFraction` + `resetTime`.
  **Antigravity (experimental stretch)**: local language-server probe (ref: n2ns/antigravity-panel).
- Reference OSS for techniques: steipete/CodexBar, robinebers/openusage, tddworks/ClaudeBar,
  ryoppippi/ccusage.

## Architecture (3 components decoupled by local files)
1. **Collector daemon** — Node 24, **zero npm dependencies** (`node:sqlite` built in; uPlot
   vendored), single long-lived process under a LaunchAgent (`KeepAlive=true`, pattern already
   proven on this Mac). Internal timers: Claude OAuth poll (180s), Codex JSONL tail (60s),
   incremental transcript ingest → SQLite → rollups → advisor. Writes `data/status.json`
   atomically (tmp+rename); serves the dashboard + JSON API on `127.0.0.1:8990`; fires Mac
   notifications via osascript at 80%/95% (de-duped per window+threshold, re-armed on reset).
   LaunchAgent uses a wrapper script resolving newest `~/.nvm/versions/node/*` (nvm not on
   launchd PATH). Fallback if node:sqlite misbehaves: better-sqlite3, isolated behind `db.js`
   (install with the mandatory `npm_config_cache=/tmp/npm-cache` prefix).
2. **Menu bar app** — tiny **native Swift NSStatusItem** app (~250 lines), built with SwiftPM
   only (Swift 6.3.3 CLT present, no Xcode needed), manual `.app` bundle (`LSUIElement=true`),
   launch-at-login via second LaunchAgent. Deliberately dumb: reads `status.json` every 30s,
   shows e.g. `C 63% · X 56%` (max utilization per provider), dropdown with all windows +
   reset countdowns + "Open Dashboard"; orange tint when any window ≥ threshold; dims to
   `C –%` with "as of <time>" when stale. (SwiftBar/xbar rejected — not installed, no brew,
   extra burden; Electron rejected — 200MB for a text label.)
3. **Dashboard** — buildless static web app (vanilla JS + vendored uPlot), served by the
   collector, tabs: Overview (gauges + reset countdowns), Claude (per-model/per-project),
   Codex, History (trend charts from daily rollups + limit snapshots, **plus the peak-hours
   section** below), Advisor.
   **Built from a Claude Design design system (user-requested)** — see next section.

## Design system via Claude Design (claude.ai/design)
Anthony chose to design the UI through the Claude Design tool so he can preview and tweak
the look before/while the dashboard is built:
- Create a design-system project **"AI Usage Dashboard"** at claude.ai/design (via the
  DesignSync tool `create_project` — none exists yet, verified). Director runs all DesignSync
  calls (they carry permission prompts); subagents author the local files.
- Build a local component library in the repo at `design/` and sync it up with the
  /design-sync skill (incremental, one component at a time — never wholesale replace):
  - **Tokens**: colors, type scale, spacing, light+dark themes.
  - **Components** (each with a preview card): limit gauge, usage-window card with reset
    countdown, provider chip, model-breakdown bar, session row, advisor verdict card,
    alert/notification banner, tab navigation, chart styling (uPlot theme), peak-hours
    heatmap (day-of-week × hour grid), menu-bar dropdown mock.
- Anthony reviews the components in the claude.ai/design pane and gives feedback in plain
  English; revisions sync back before the dashboard tabs are assembled from these components.
- The dashboard's `style.css` + tab UIs consume the SAME token/CSS files that are synced to
  Claude Design, so the shipped app and the design system can't drift; later visual tweaks
  go design-first, then sync.
- Chart visuals also follow the dataviz skill conventions (load it when building charts).

**Hard display rule**: API/rollout utilization is the authoritative limit % everywhere;
locally-summed tokens power breakdowns/trends/advisor only, labeled "measured locally".

## Key contracts
- **Provider plugin contract** (`collector/providers/INTERFACE.md`): each provider = one file
  exporting `collectLimits(ctx) → {windows:[{key,label,utilization,resetsAt,windowMinutes?}], meta, source}`
  and `collectEvents(ctx,cursors) → {events:[UsageEvent], cursors}`; typed ProviderError
  (auth/rate_limited/network/format). Phase 6 Gemini = one new file + config flag, zero core changes.
- **status.json** (collector → menubar/dashboard): `schemaVersion`, per-provider
  `{ok, stale, lastSuccessAt, plan, windows[], today{... byModel}}`, `alerts[]`,
  `menubar{text, tooltip, attention}`. No secrets ever in status.json/DB/logs.
- **SQLite schema** (`data/usage.db`, WAL): `usage_events` (raw, PK request_id),
  `limit_snapshots` (every poll — powers % history), `sessions` (rollup: turns, models,
  tool_calls, subagents, files_edited, first_prompt), `daily_rollups` (forever;
  PK day+provider+model+project; includes `weighted`), `hourly_rollups` (forever, tiny;
  PK day+hour+provider; tokens + weighted — powers peak-hours analysis), `advisor_sessions`,
  `advisor_weekly`, `notify_state`, `file_cursors` (inode+offset incremental reads), `meta`.
  `weighted` = tokens × config weight `{fable:5, opus:5, sonnet:1, haiku:0.25}` (documented
  as estimates of how models count against Max limits; tunable in config.json).
- **HTTP API**: `/api/status`, `/api/history?days=`, `/api/sessions?`, `/api/advisor`,
  `/api/peak-hours?days=` (day-of-week × hour-of-day aggregation, per provider),
  `POST /api/test-notification`.

## Peak hours / time-frame analysis (added on resume, 2026-07-15)
Show Anthony WHEN his tokens get burned, so he can see which times of day and days of the
week push him toward his limits:
- **Data**: a small `hourly_rollups` table (PK day+hour+provider, tokens + weighted tokens,
  kept forever) maintained by the same rollup pass as daily_rollups; hours bucketed in the
  Mac's local timezone (America/Los_Angeles). Raw `usage_events` timestamps make backfill
  for existing history a one-time SQL pass.
- **API**: `/api/peak-hours?days=` → per provider: a 7×24 grid (day-of-week × hour) of
  tokens/weighted, plus a ranked "top time frames" list of contiguous heavy blocks (e.g.
  "Sun 8–11 PM", "Tue 4–8 PM") with share-of-week percentages.
- **UI (History tab)**: a peak-hours heatmap (7×24 grid, color = weighted tokens, dataviz
  skill conventions) + a plain-English summary card: "Your heaviest hours are Sun 8–11 PM —
  about 34% of your weekly usage." Labeled "measured locally" per the hard display rule.
- **Advisor tie-in (Phase 4)**: the Sunday weekly report names the top time frames and,
  when a limit was hit or nearly hit, points at the window that drove it ("most of Tuesday's
  spike landed in the 4–8 PM block").
- **Design system**: one new component, `peak-hours-heatmap`, with a preview card like the
  others.
- **Provider "busy hours" (Anthony's clarified intent, researched 2026-07-15)**: Anthony
  asked for Claude's OWN peak/busy hours where tokens count more against limits. Verified
  via web research: Anthropic DID throttle Pro/Max quotas during weekday peak windows
  (roughly 5–11 AM PT, cutting available quota by up to half), but **removed peak-hour
  reductions entirely on 2026-05-06** (alongside doubling 5-hour limits, enabled by their
  SpaceX compute deal). As of resume there is NO time-of-day multiplier — a token at 6 AM
  counts the same as at midnight. Plan response: (a) the heatmap card carries a fine-print
  note stating this, so Anthony knows timing his usage currently doesn't stretch his limits;
  (b) `config.json` gains an empty `providerPeakWindows` map ({provider: [{days, startHour,
  endHour, note}]}) — if Anthropic ever reintroduces peak-hour throttling, filling in the
  config shades those windows on the heatmap and the advisor warns "you do most of your
  heavy work inside Claude's peak window" with zero code changes.
Build order: the design component lands in Phase 3a; rollups + API + History-tab UI +
providerPeakWindows config in 3b; the weekly-report mention in 4.

## Model advisor v1 (heuristic, explainable, no API calls)
Features per session: turns, output tokens, tool calls, files edited, subagent count,
duration, weighted tokens, first-prompt keyword hits (heavy: plan/architecture/refactor/
migrate…; light: typo/rename/tweak/summarize…). Tier rules (first match, each emits a
plain-English reason): **T3 Opus/Fable-justified** (subagents ≥1 OR turns ≥25 OR files ≥8 OR
heavy+output ≥20k) → **T1 Haiku-adequate** (turns ≤5 AND files ≤2 AND no subagents AND
output ≤5k, OR light+turns ≤8) → **T2 Sonnet-adequate** (rest). Sessions <2 turns skipped.
Savings = weighted_used × weight-ratio, shown as tokens AND "≈N% of your weekly limit"
(calibrated weekly, labeled approximate). Sunday weekly habits report with top-5
over-provisioned sessions + headline. Rules live as a data table in `rules.js` for easy tuning.
**Covers Codex too**: the same tier rules classify Codex sessions (features come from the same
`sessions` table), and a per-provider model ladder in config maps tiers to models —
Claude: haiku→sonnet→opus/fable; Codex: mini models→standard→sol/high-effort — so the advisor
recommends e.g. "gpt-5.5-mini would have handled this" with its own configurable weights.

## File layout (abridged)
```
~/Projects/ai-usage-dashboard/
├── config/config.json            # port 8990, intervals, thresholds [80,95], model weights
├── collector/ main.js  lib/{db,jsonl-cursor,status-writer,http-server,notify,rollups,heartbeat}.js
│             providers/{INTERFACE.md,claude.js,codex.js,gemini.js(P6)}
│             advisor/{features,rules,classify,weekly-report}.js
├── design/   tokens.css components/*/{index.html,preview.html}   # synced to claude.ai/design
├── dashboard/ index.html app.js style.css tabs/*.js vendor/uplot.min.{js,css}  # consumes design/tokens.css
├── menubar/ Package.swift Sources/AIUsageMenuBar/{main,StatusModel,MenuBuilder}.swift bundle/Info.plist
├── scripts/ install.sh uninstall.sh build-menubar.sh launchd/*.plist.template
├── tests/ fixtures/ *.test.js     # node --test, fixtures captured from real local files
├── data/ (gitignored: usage.db, status.json, collector.log)
└── docs/ USER-MANUAL.md SETUP-GUIDE.md CREATION-GUIDE.md TROUBLESHOOTING.md DATA-SOURCES.md
```

## Phases, delegation, verification
Director (Fable): Phase 0 scaffold + fixtures, reviews every module against INTERFACE.md,
personally runs each phase's verification before reporting done.

| Phase | Deliverable | Builders | Verification (what Anthony sees) |
|---|---|---|---|
| 0 | Repo, scaffold, config, INTERFACE.md, schema, real-data fixtures | Director | Private repo on GitHub; fixtures parse |
| 1 | Collector core + Claude & Codex providers + SQLite + status.json | db/cursor/rollups → **Opus**; claude.js, codex.js, main loop → **Sonnet**; fixture tests → **Haiku** | status.json % cross-checked against Claude Code's own /usage and Codex's display |
| 2 | Native Swift menu bar app + bundling script | **Opus** (SwiftPM-no-Xcode bundling is the fiddly bit; CodexBar as reference) | Anthony sees "C 63% · X 56%" in his menu bar; dropdown works; staleness tested by pausing collector |
| 3a | Design system: `design/` tokens + component library, Claude Design project created & synced (/design-sync) | components → **Sonnet**; DesignSync calls → Director | **Anthony browses the components at claude.ai/design**, requests tweaks in plain English; revisions re-synced until he's happy |
| 3b | Dashboard (Overview/Claude/Codex/History incl. peak-hours heatmap + hourly_rollups + /api/peak-hours) built FROM the approved design system + launch.json entry | **Sonnet** (http server, tabs, charts; dataviz conventions, no emoji) | Anthony clicks "Open Dashboard", browses real data in the approved look incl. his real peak hours; director verifies numbers match sources |
| 4 | Advisor engine + Advisor tab + weekly report | features/rules/classify → **Opus**; report + tab → **Sonnet** | Advisor lists his real sessions with reasons; director spot-reviews 10 classifications, tunes rules |
| 5 | Notifications, LaunchAgents, install.sh, heartbeats, all docs | notify → **Haiku**; install/plists/docs → **Sonnet** | install.sh run end-to-end; test notification fires; heartbeats in ~/Automation/heartbeats.jsonl; Anthony's ONLY manual steps: Keychain "Always Allow" + Allow notifications (click-by-click in SETUP-GUIDE) |
| 6 (stretch) | Gemini provider via contract; Antigravity experimental probe eval | **Sonnet** | Third chip appears with zero core changes |

Phases 1–2 already deliver daily-driver value; 3–5 land independently. Commit + push at
every phase milestone with plain-English messages.

## Top risks & mitigations
- **Claude token hourly expiry** (routine): never refresh; re-read Keychain each poll; show
  dimmed last-known % "as of <time>"; self-heals on next Claude use.
- **Keychain prompt under launchd**: one-time "Always Allow" documented; on denial, degrade
  to transcript-only stats.
- **Undocumented endpoint 429s/changes**: exact UA, ≥180s spacing, backoff w/ Retry-After;
  stale-not-crash; DATA-SOURCES.md records the contract for fast future repair. Codex's
  primary source is offline by design.
- **JSONL format drift**: tolerant parsers, skip+count malformed lines, `parse_errors`
  surfaced in /api/status, fixture tests pin shapes.
- **Local sums ≠ official %** (certain): authoritative-% display rule above.
- **Weekly reset cadence anomalies** (observed upstream): treat resets_at as display data;
  sanity-flag resets >8 days out.
- **DB growth**: rollups tiny; revisit only if usage.db >500MB.

## Standing conventions
Private repo via gh (lovelaceaml-hub); plain-English commits; docs/USER-MANUAL + SETUP-GUIDE +
CREATION-GUIDE + TROUBLESHOOTING + DATA-SOURCES kept current; secrets read-only at runtime,
never persisted/logged/committed; data/ gitignored; loopback-only server; no emoji in UI;
heartbeats join the existing monitoring; every phase director-verified on the real system
before being reported done; remaining Anthony steps tracked as "pending Anthony".
