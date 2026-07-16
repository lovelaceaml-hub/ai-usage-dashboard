# Project status — updated 2026-07-16 (fourth session): Phase 4 advisor BUILT

**Fourth session note:** Phase 4 was built in a REMOTE Claude Code session (cloud
container, not Anthony's Mac). Everything is tested (85/86 tests; the one failure is a
container-filesystem quirk, see gotchas) and was smoke-tested end-to-end in the
container — including against the container's own real Claude Code transcript, which the
collector ingested and classified live. Still pending ON THE MAC: restart the collector
(it's running pre-Phase-4 code, so /api/sessions and /api/advisor still 501 there and
the Advisor tab shows its "restart the collector" message), then the director
spot-reviews ~10 real classifications per the plan's Phase 4 verification.

Read this first when resuming. The full plan lives at
`~/.claude/plans/i-want-to-build-magical-catmull.md` (approved by Anthony), with a
backed-up copy at `docs/PLAN.md`; contracts in `collector/providers/INTERFACE.md`;
endpoint details in `docs/DATA-SOURCES.md`.

**New feature added to the plan on resume (Anthony's request): peak-hours analysis** —
which times of day / days of week burn the most tokens. See the "Peak hours / time-frame
analysis" section of the plan: `hourly_rollups` table + `/api/peak-hours` + History-tab
heatmap + weekly-report mention. Design component `peak-hours-heatmap` lands in 3a; the
rest in 3b/4.

**Clarified 2026-07-15 evening:** Anthony also meant Claude's own busy/peak hours where
tokens count more against plan limits. Researched: Anthropic's peak-hour quota reductions
(weekday ~5–11 AM PT, up to half quota) were REMOVED on 2026-05-06 — no time-of-day
multiplier exists today. Plan handles it via a fine-print note on the heatmap plus an empty
`providerPeakWindows` config hook so the feature lights up with config-only changes if
Anthropic reintroduces peak throttling. See the plan's peak-hours section.

## What is DONE and verified live

- **Phase 0** — repo, contracts, schema, sanitized fixtures. Pushed to private GitHub
  `lovelaceaml-hub/ai-usage-dashboard`.
- **Phase 1 — collector (DONE)**: `node collector/main.js` daemon. Verified live: ingested
  24,018 Claude + 3,322 Codex events (11 days of history), 41/41 tests pass (`npm test`).
  Serves `http://127.0.0.1:8990/api/status`; writes `data/status.json` + `data/usage.db`.
  - Claude limits: OAuth endpoint (works only when Keychain token is fresh — it was expired
    most of today) + **statusline fallback, LIVE and proven**: `statusLine` added to
    `~/.claude/settings.json` (Anthony approved) → `scripts/claude-statusline.js` writes
    `data/claude-ratelimits.json` during any Claude Code session. Note: statusline payload
    sometimes carries only `five_hour` (seven_day appears intermittently — known quirk).
  - Codex limits: local rollout JSONL + `wham/usage` network fallback (fixed to the real
    2026 response shape `body.rate_limit.primary_window{used_percent,limit_window_seconds,
    reset_at}` — verified live, weekly 61%).
  - Per-model detail works for BOTH providers (Claude: fable/opus/sonnet/haiku seen;
    Codex: gpt-5.6-sol/terra per-turn attribution). "<synthetic>" Claude lines filtered.
- **Phase 2 — menu bar app (DONE)**: native Swift, `scripts/build-menubar.sh` →
  `build/AI Usage.app`. Verified running in Anthony's menu bar showing "C 75% · X 61%".
  Handles missing/stale/malformed status.json ("AI –"). Visual screenshot was TCC-blocked;
  Anthony can confirm visually.

- **Phase 3b — dashboard web app (DONE, director-verified 2026-07-15 night)**:
  buildless static app in `dashboard/` (vanilla JS + vendored uPlot 1.6.32), served by the
  collector at http://127.0.0.1:8990/. Five tabs: Overview (gauges, alerts), Claude and
  Codex (per-model + per-project, shared `tabs/provider-detail.js`), History (uPlot trend
  charts + the peak-hours 7x24 heatmap + top-time-frames + May-2026 fine print), Advisor
  (honest Phase-4 placeholder). Engine side: `hourly_rollups` table + one-time backfill
  (guard key `hourly_backfill_v1`; backfilled 13 days -> 109 rows on restart),
  `/api/peak-hours?days=` (contract documented in http-server.js), `/design/` static mount
  (dashboard links design CSS directly so app and design system cannot drift),
  `providerPeakWindows: {}` config hook. Verified: 53/53 tests; hand-run SQL aggregation
  over usage_events matched the API's heatmap cell exactly (tokens identical, weighted
  within rounding); all five tabs clicked through in Light AND Dark with zero console
  errors; path-traversal attempt on /design/ correctly 404s; Codex 100%-weekly alert
  banner rendering live. launch.json (Projects root) gained an `ai-usage-dashboard`
  entry (port 8990).

- **Phase 4 — advisor engine + tab (BUILT 2026-07-16, pending on-Mac verification)**:
  - **Session facts at ingest**: claude.js now also extracts, in the same single pass
    as events, per-session tool-call counts, edited-file paths (Edit/Write/MultiEdit/
    NotebookEdit inputs; new `session_files` table keeps them distinct), and the
    opening user prompt (only lines with `parentUuid: null`, so a mid-file cursor never
    stores a wrong "first" prompt). `applySessionFacts` (db.js) fills the sessions
    columns Phase 1 left for later: tool_calls, files_edited, first_prompt. Contract
    documented in INTERFACE.md (`sessionFacts` is optional — codex.js doesn't emit it).
  - **Engine** (`collector/advisor/`): `rules.js` — the tier rules as a data table
    (first match wins, every rule emits a plain-English reason, thresholds exactly per
    plan; documented confidence heuristic), `features.js` — per-session features with
    weighted usage computed from usage_events via the shared formula, `classify.js` —
    tierOfModel (ladder-name match, weight fallback: fable→T3, terra→T2), savings =
    weighted_used x weight-ratio, persisted to advisor_sessions; re-classifies sessions
    ended within 14 days on every ingest tick, `weekly-report.js` — Sunday report for
    the completed week (headline, top-5 over-provisioned sessions, savings calibrated
    to "~N% of your weekly limit" via the week's own snapshots, top time frames from
    the same aggregation as /api/peak-hours), stored in advisor_weekly, generated by an
    hourly daemon check (`maybeGenerateWeeklyReport`) so quiet weeks still get one.
  - **Shared libs extracted** so numbers can't drift: `lib/weighting.js` (modelWeight +
    weighted formula — rollups.js now imports it) and `lib/peak-hours.js` (the whole
    peak-hours aggregation, moved out of http-server.js unchanged).
  - **API**: `/api/sessions?days=&provider=&limit=` (sessions joined with verdicts,
    newest first, limit clamped to 500) and `/api/advisor?days=` (latest weekly report +
    trailing-window summary with per-provider calibration + top savings opportunities).
    Both 501 stubs are gone.
  - **Advisor tab** (`dashboard/tabs/advisor.js`): weekly-report card, plain-English
    summary line, "Worth a second look" advisor-cards (verdict badge, first prompt,
    reason with confidence, savings as % of weekly limit or weighted tokens when a
    provider has no calibration), recent-sessions table with T1/T2/T3 tier tags, honest
    empty/error states (including "restart the collector" for 501). Verified in the
    container in Light AND Dark via headless Chromium; only console error is the
    long-standing missing /favicon.ico.
  - Tests: 33 new (session facts, rules matrix, classify end-to-end incl. re-classify
    on growth and the codex ladder, weekly report + calibration math, both endpoints).

## What is IN PROGRESS

- **Phase 3a — design system (BUILT, director-reviewed, awaiting Anthony)**: all 11
  components done (`component.css` + `preview.html` each, `@dsCard` markers): foundations,
  limit-gauge, window-card, provider-chip, model-bar, session-row, advisor-card,
  alert-banner, tabs, chart-theme, **peak-hours-heatmap** (new feature), plus
  `design/index.html` gallery with Auto/Light/Dark toggle. tokens.css gained no new
  tokens but two dark-mode fixes (chart-* aliases re-declared per theme; `[data-theme]`
  subtrees re-resolve `color`). Director verified visually via local server (launch.json
  entry `ai-usage-design`, port 8094, serves the design/ folder). Committed + pushed.
  REMAINING for 3a: Anthony reviews the components at claude.ai/design and requests
  tweaks in plain English; revisions get re-synced until he's happy.
- **Claude Design project SYNCED (2026-07-15 evening)**: "AI Usage Dashboard", projectId
  `2ea8dcef-8541-474f-9730-efb07ceb4aae` — all 24 files uploaded (tokens.css, index.html,
  11 components x2), paths relative to design/ so relative CSS links resolve. Future
  syncs: DesignSync list_files → finalize_plan (localDir = design/) → write_files,
  incremental, one component at a time.

## What is NOT started (per plan phases)

- 5 notifications (notify.js), LaunchAgents (collector + menubar login item; nvm-resolving
  wrapper — see anthony-mac-environment skill), install.sh/uninstall.sh, full docs
  (USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, TROUBLESHOOTING).
- 6 (stretch) Gemini provider, Antigravity eval.

## Currently running on this Mac (not yet installed as LaunchAgents)

- **The collector needs a RESTART to pick up Phase 4** (new advisor endpoints and the
  session-facts ingest; until then /api/sessions and /api/advisor 501 and the Advisor
  tab shows its restart message). On restart the advisor backfills verdicts for every
  session already in the DB and generates the completed week's report.
- Collector daemon: it DID die during the pause before the third session (found dead
  2026-07-15 night, last status.json write 5:20 PM) — restarted with the new Phase 3b
  code (hourly backfill ran on startup). If it dies again before Phase 5 installs the
  LaunchAgent, restart with `cd ~/Projects/ai-usage-dashboard && node collector/main.js`
  (background), or use the Projects-root launch.json entry `ai-usage-dashboard`.
- Menu bar app: `build/AI Usage.app` is running; it survives the session but will show
  "AI –" ~10 min after the collector stops. Relaunch: `open "build/AI Usage.app"`.
- Note: Claude % can show stale between Claude Code sessions (Keychain token expires,
  statusline only writes during sessions) — it self-heals on the next session; not a bug.

## Gotchas discovered (don't relearn these)

- Keychain OAuth token (`Claude Code-credentials`) refreshes ONLY when the claude CLI is
  used; the desktop app's auth is internal. Hence the statusline fallback. NEVER refresh
  the token ourselves.
- macOS Python lacks SSL certs — use `node` for any scripted HTTPS tests.
- `node -e` with require+top-level-await fails: use `node --input-type=module -e`.
- Claude transcripts only span ~11 days (auto-cleanup) — history accumulates in our DB from
  now on, which is the point of limit_snapshots/daily_rollups.
- Statusline payload uses `used_percentage` (+ sometimes `utilization`), epoch-second
  `resets_at`; may omit windows.
- security dump-keychain and edits to ~/.claude/settings.json are classifier-gated; get
  Anthony's OK first (he already approved the statusLine entry — it's in place).
- rollups.js uses a raw NUL byte (0x00) as its internal map-key separator — grep treats
  the file as binary and silently finds nothing. Use `grep -a` on that file.
- status-writer.test.js used to be flaky in Pacific evenings (it stamped rows with the
  UTC day but the code reads the local day) — fixed 2026-07-15; keep new tests on local
  days.
- The in-app Browser pane sometimes produces a half-black screenshot mid-scroll and
  ignores same-page hash-only navigate() calls — set `location.hash` via javascript_tool
  instead; neither is a dashboard bug.
- Two tests are environment-sensitive, discovered running in a UTC cloud container:
  the hourly-rollups local-vs-UTC test needs a non-UTC timezone (`TZ=America/Los_Angeles
  npm test` anywhere that isn't the Mac), and the jsonl-cursor inode-rotation test can
  fail on filesystems that reuse inodes immediately (container overlayfs). Both pass on
  the Mac; neither is a code bug.
- `first_prompt` stays NULL for sessions whose opening lines were ingested before
  Phase 4 existed (cursors are already past them). The advisor tolerates that — the
  card says "(first prompt not captured for this session)". Same for tool_calls/
  files_edited on pre-Phase-4 sessions: they read 0, which can only make verdicts more
  conservative (T1 needs files <= 2 anyway; T3-by-files just never triggers).

## Subagent delegation map (per approved plan)

Opus: storage/advisor engines, Swift app (all done except advisor). Sonnet: providers,
daemon glue, design system, dashboard, docs. Haiku: tests, notify.js. Director (Fable)
reviews everything, runs all verifications, does all DesignSync/settings/commit actions.
