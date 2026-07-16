# AI Usage Dashboard

A Mac menu bar widget + local dashboard that shows Anthony everything about his AI
subscription usage in one place:

- **Claude (Max plan)** — official limit percentages for the 5-hour session, weekly, and
  weekly per-model windows, with exact reset times, plus per-model (Fable/Opus/Sonnet/Haiku)
  and per-project token detail from Claude Code's local records.
- **Codex (ChatGPT Plus)** — limit percentage, window, and reset time read straight from
  Codex's local session files, with per-model (Sol/Terra/Luna/mini/…) token detail.
- **History kept forever** with trend charts, per-project breakdowns, a **peak-hours
  heatmap** showing which days and hours of the week burn the most tokens, Mac
  notifications before a limit is hit, and a **model advisor** that explains when a
  cheaper model would have done the job: every session gets a plain-English verdict
  (with the reasoning shown), flagged sessions show the estimated savings as an
  approximate share of the weekly limit, and a Sunday weekly report sums up the habits
  — including the week's top time frames.
  (Note: Claude itself has no busy-hour penalty — Anthropic removed peak-hour limit
  reductions in May 2026, so a token counts the same at any time of day. The heatmap is
  about *your* habits, and a config hook exists in the plan in case peak throttling ever
  returns.)

## How it fits together

- `collector/` — a small always-running program (Node.js, zero dependencies) that gathers
  the data, stores it in `data/usage.db` (SQLite), writes `data/status.json`, serves the
  dashboard at http://127.0.0.1:8990, and fires notifications.
- `menubar/` — a tiny native Mac menu bar app (Swift) that shows e.g. `C 63% · X 56%`.
- `dashboard/` — the web dashboard the menu bar opens.
- `design/` — the visual design system, kept in sync with the "AI Usage Dashboard" project
  on claude.ai/design.
- `docs/` — plain-English manuals: USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, and more.

Everything is local-only: the server binds to 127.0.0.1 and no secrets are ever stored,
logged, or committed.
