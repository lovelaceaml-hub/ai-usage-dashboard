# AI Usage Dashboard

A Mac menu bar widget + local dashboard that shows Anthony everything about his AI
subscription usage in one place:

- **Claude (Max plan)** — official limit percentages for the 5-hour session, weekly, and
  weekly per-model windows, with exact reset times, plus per-model (Fable/Opus/Sonnet/Haiku)
  and per-project token detail from Claude Code's local records.
- **Codex (ChatGPT Plus)** — limit percentage, window, and reset time read straight from
  Codex's local session files, with per-model (Sol/Terra/Luna/mini/…) token detail.
- **Antigravity (Google AI Pro)** — live quota bars for each model pool (Gemini models
  share one pool; Claude + GPT models share another) with exact reset times, read from
  the Antigravity IDE's own local status endpoint — chips under each bar show exactly
  which models it covers, plus a Monthly credits section for the plan's credit pools.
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

## How it fits together

- `collector/` — a small always-running program (Node.js, zero dependencies) that gathers
  the data, stores it in `data/usage.db` (SQLite), writes `data/status.json`, serves the
  dashboard at http://127.0.0.1:8990, and fires notifications.
- `menubar/` — a tiny native Mac menu bar app (Swift) that shows e.g. `C 63% · X 56% · A 23%`.
- `dashboard/` — the web dashboard the menu bar opens.
- `design/` — the visual design system, kept in sync with the "AI Usage Dashboard" project
  on claude.ai/design.
- `docs/` — plain-English manuals: USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, and more.

Everything is local-only: the server binds to 127.0.0.1 and no secrets are ever stored,
logged, or committed.
