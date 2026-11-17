# AI Usage Dashboard

Current upgrade (November 17, 2026): a compact strip keeps four provider symbols and usage rings visible for Claude, Codex, Copilot and Antigravity. Hover a ring for that service's usage, resets and freshness. Click it to open that provider, or right-click for the four usage cards and details. Copilot shows verified monthly credits and remaining allowance. Antigravity lists current models separately from automatic delegation, which uses Hydrogen for routine work and Argon for harder analysis. Existing desktop sheep and notification preferences are preserved. [Current handoff](docs/HANDOFF.md).

## Quick links

- **Website:** http://127.0.0.1:8990 (Mac) · https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990 (Phone via Tailscale). See the [Setup Guide](docs/SETUP-GUIDE.md).
- **Status:** Live (Local + Tailscale)
- **Docs:**
  - [User Manual](docs/USER-MANUAL.md) — guide to the menu bar widget and dashboard
  - [Setup Guide](docs/SETUP-GUIDE.md) — getting this running on a Mac from scratch
  - [Creation Guide](docs/CREATION-GUIDE.md) — how the app works under the hood
  - [Troubleshooting](docs/TROUBLESHOOTING.md) — fixes for common problems, one line each
  - [Handoff](docs/HANDOFF.md) — briefing for picking up the project
  - [Data Sources](docs/DATA-SOURCES.md) — where every dashboard number comes from
  - [Status Contract](docs/STATUS-CONTRACT.md) — the exact shape of status.json, for the Swift app and dashboard to stay in sync
  - [UI Quality Report](docs/UI-QUALITY-REPORT.md) — latest desktop, phone, accessibility, and performance verification
  - Latest plan: [Results tab](docs/PLAN-2026-10-RESULTS-TAB.md), complete and live 2026-10-02 ([run tree](docs/runs/2026-10-results-tab/INDEX.md)): a Results tab (success, time and cost per model and effort), Lane Planner track-record badges and current models, Advisor under the Opus 5.5 only ruling, and complete helper logging. No active plan.
  - Earlier plans, all complete: the [usage accuracy and whole-app review](docs/PLAN-2026-08-USAGE-ACCURACY-REVIEW.md) (2026-08-21, with Antigravity follow-ups on 2026-09-03), the [Lane Planner app.js split](docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md) (2026-09-22) and the [board.js split](docs/PLAN-2026-09-BOARD-JS-SPLIT.md) (2026-09-22)
  - [Lane Planner plan](file:///Users/anthony/Projects/docs/PLAN-lane-planner.md): the plan behind the Lane Planner page below
  - [Lane Planner follow-up plan](file:///Users/anthony/Projects/docs/PLAN-lane-planner-followups.md) and [wave 2 plan](file:///Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md): the two waves that added work orders, plan import, the lane countdown, the fallback swap, and the run view
  - [Lane Planner wave 3 plan](file:///Users/anthony/Projects/docs/PLAN-lane-planner-wave3.md): teams, the core orchestrator, and the chart view. Complete 2026-09-09: Teams and the team chart shipped and passed their completion review (see the [Handoff](docs/HANDOFF.md)). Visual direction: https://claude.ai/code/artifact/e1cfb505-abf3-441d-b0b9-cce2b2818078
  - [Pool Reset Rule plan](file:///Users/anthony/Projects/docs/PLAN-pool-reset-rule.md): tells a lapsed pool window apart from an unreadable one, so a genuinely empty bucket stops reading unknown. Ships before wave 3, since both own rules.js. Shipped 2026-09-07: a lapsed window on a fresh provider entry now reads 0 percent (reset) instead of unknown. Lane L4's commit the same day (collector/providers/claude.js) adds a 15-minute retry to the collector's Claude login lookup, with neutral mid-refresh wording that gives way to the normal sign-in alert after an hour, or sooner once the refresh helper confirms the login is gone.
  - [Original plan](docs/PLAN.md) — historical original build plan, now superseded
  - [All documents →](docs/)
- **Results tab:** http://127.0.0.1:8990/#results (Mac) · https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/#results (Phone). See the [User Manual](docs/USER-MANUAL.md#results).
- **Lane Planner:** http://127.0.0.1:8990/lane-planner (Mac) · https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/lane-planner (Phone via Tailscale). See the [User Manual](docs/USER-MANUAL.md#lane-planner).

A Mac menu bar widget + local dashboard that shows Anthony everything about his AI
subscription usage in one place:

- **Claude (Max plan)** — official limit percentages for the 5-hour session, weekly, and
  weekly per-model windows, with exact reset times, plus per-model (Fable/Opus/Sonnet/Haiku)
  and per-project token detail from Claude Code's local records.
- **Codex (ChatGPT Plus)** — limit percentage, window, and reset time read straight from
  Codex's local session files, with independent rows for the current GPT-6 Luna,
  GPT-6.1 Sol and GPT-6 Astra, then the older GPT-5.6 Sol, GPT-5.6 Terra, GPT-5.6 Luna,
  GPT-5.5, GPT-5.4 Mini, GPT-5.3 Codex Spark, and Internal auto review.
  The dashboard also shows locally measured effort, first-token time, turn duration, and
  output speed when the source provides enough data.
- **Antigravity (Google AI Pro)** — live quota bars for all four of its limits: a 5-hour
  and a weekly limit for the Gemini models, and the same pair for the Claude + GPT models
  it hosts, each with its exact reset time, read from the same local endpoint the
  Antigravity IDE's own limits panel uses — chips under each bar show exactly which models
  it covers, plus a Monthly credits section for the plan's credit pools. A **This week by
  model** list shows each model's share of the weekly limits: Antigravity reports no token
  counts, so that share is sampled once a minute by watching which model is selected when
  each limit moves, and anything it can't place stays visible as its own row.
- **Copilot Pro+**: personal AI-credit consumption from GitHub's documented billing API, with remaining allowance only for a month verified in account billing.
- **Honest by design** — a number is only shown as current when it really is: expired
  windows and values that have stopped moving upstream render as "–%" with a plain
  explanation ("official number looks stuck, awaiting fresh data"), fake reset times are
  detected and hidden, and an "Action needed" banner tells you the one-step fix when
  there is one (e.g. run `claude` once in Terminal to refresh Claude's login).
- **History kept forever** with trend charts, per-project breakdowns, a **peak-hours
  heatmap** showing which days and hours of the week burn the most tokens, Mac
  notifications before a limit is hit, and a "model advisor" that explains when a cheaper
  model would have done the job.
  (Note: Claude itself has no busy-hour penalty — Anthropic removed peak-hour limit
  reductions in May 2026, so a token counts the same at any time of day. The heatmap is
  about *your* habits, and a config hook exists in the plan in case peak throttling ever
  returns.)
- **Lane Planner**: a page for laying out a parallel work plan by dragging model cards
  onto writer, reviewer, critic, and researcher slots, then writing the finished plan file
  and its record tree for you. It reads live pool percentages and warns (never blocks) on
  a risky choice. Reachable at http://127.0.0.1:8990/lane-planner on the Mac and at
  https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/lane-planner on the phone. See the
  [User Manual](docs/USER-MANUAL.md#lane-planner) for the full walkthrough.

## How it fits together

- `collector/` — a small always-running program (Node.js, zero dependencies) that gathers
  the data, stores it in `data/usage.db` (SQLite), writes `data/status.json`, serves the
  dashboard at http://127.0.0.1:8990, and fires notifications.
- `menubar/`: a native Mac menu bar app (Swift) with four visible provider rings, direct app clicks and detailed provider cards,
  and the three winged desktop sheep that float above every app and Space with the same
  numbers always visible under them (see the User Manual).
- `dashboard/` — the web dashboard the menu bar opens.
- `dashboard/lane-planner/` - the Lane Planner page. Two plans broke its `app.js` up on
  2026-09-22, both pure code motion with no change to how the page looks or behaves. The
  work then lived in twenty modules plus a 394-line entry file (on 2026-11-03 the folder
  holds 25 modules beside a 423-line `app.js`). Below the board:
  `teams.js` (team defaults, helpers and plan-team parsing), `util.js` (small helpers),
  `focus.js` (focus preservation, the API error banner, copy), `api.js` (the in-page mock
  and the fetch helpers), `state.js` (the board state and model helpers), `layout.js`
  (layout assembly), `warnings.js` (kept warnings and the fallback swap) and
  `pool-badges.js` (pool badges and countdowns). The board itself, once a single
  1,400-line `board.js`, is now nine: `assign.js` (putting a model into a slot),
  `selection.js` (which card or slot is picked), `tray.js` (the model card strip, drag
  and touch), `slot.js` (one slot card and its reviewer blocks), `columns.js` (the
  Critics, Writers, Researchers and Integration columns), `teams-strip.js` (the teams
  panel, add and delete), `view.js` (Board or Chart, Planned or Live), `preview.js` (the
  plan markdown and kickoff prompt) and `board.js`, down to 90 lines holding only
  `renderBoard` and `renderAll`. Then `layouts-menu.js` (the Layouts menu, presets and
  saved layouts) and `write-dialog.js` (the write dialog). `app.js` still exports every
  name it exported before either split. The full map, with each module's real imports
  and exports and the rules that keep the load order safe, is in
  [HANDOFF](docs/HANDOFF.md#lane-planner-module-map-as-shipped-2026-09-22).
- `design/` — the visual design system, kept in sync with the "AI Usage Dashboard" project
  on claude.ai/design.
- `docs/` — plain-English manuals: USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, and more.

Everything is local-only: the server binds to 127.0.0.1 and no secrets are ever stored,
logged, or committed.
