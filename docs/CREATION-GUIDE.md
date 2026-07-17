# Creation Guide — how the AI Usage Dashboard is built

This explains how the app works under the hood, in plain language, so it can be
understood, changed, or rebuilt later — by Anthony, by Claude in a future session, or by
anyone else who opens this folder cold. It's written with a "for the curious" tone, but
every technical claim below was checked against the actual code, not just remembered.

---

## The big picture

Three pieces work together, all running locally on Anthony's Mac — nothing about this app
talks to the internet except to read data that Claude/Codex/Antigravity themselves already
put on this Mac, or (for Claude) to call Anthropic's own official usage endpoint.

1. **A collector** (`collector/main.js`) — a small program that runs constantly in the
   background. On a repeating schedule, it looks at each AI app's own local files or local
   network endpoints, figures out "how much of my quota is used and when does it reset,"
   and:
   - saves a running history of every individual usage event to a small database file
     (`data/usage.db`),
   - writes one summary file (`data/status.json`) that always reflects the latest known
     numbers,
   - serves a small website (the dashboard) at `http://127.0.0.1:8990`,
   - fires a Mac notification when usage crosses a warning threshold.
2. **A menu bar app** (`menubar/`) — a tiny native Mac app (written in Swift, Apple's
   programming language) that lives in the top-right menu bar. It doesn't calculate
   anything itself — it just reads `data/status.json` every 30 seconds and shows a short
   summary like `C 42% · X 61% · A 23%`.
3. **A web dashboard** (`dashboard/`) — a full-page view with tabs for each provider,
   history charts, and advice, opened by clicking the menu bar icon (or by visiting
   `http://127.0.0.1:8990` directly). It's served by the same collector program.

Both the menu bar app and the dashboard are purely *readers* — the collector is the only
piece that ever fetches real data or writes to disk. That separation is deliberate: if the
menu bar app or the dashboard ever breaks, the collector (and your saved history) is
unaffected.

---

## Piece by piece

### `collector/` — the daemon

- **`main.js`** is the entry point. It reads `config/config.json`, opens the database,
  and then runs forever on a set of independent timers (loaded from
  `config.pollIntervals`): one per provider to fetch limits, one to ingest new usage
  events from transcripts, and one to write `status.json`. Every timer's work is wrapped
  so that one provider having a bad day (a network hiccup, a missing file) never takes
  the whole daemon down or affects the others. It can also be run as `node
  collector/main.js --once` (do one round and exit — useful for testing) or `--rebuild`
  (recompute the daily history tables from scratch).
- **`providers/`** — one file per AI service (`claude.js`, `codex.js`, `antigravity.js`,
  and `gemini.js`, which exists but is switched off in config). Every provider file has
  to implement exactly the same two functions — the shared contract is written out in
  `providers/INTERFACE.md`:
  - `collectLimits(ctx)` — returns the current quota windows (like "5-hour session: 42%
    used, resets at 3:14 PM") plus a `source` label saying where the number came from.
  - `collectEvents(ctx, cursors)` — returns any new individual usage records (for
    per-model/per-project breakdowns) since the last time it was called.
  A provider is never allowed to import another provider's code or any dashboard code —
  that keeps them independent, so adding a new AI service later is just "add one new file
  plus a config flag," not a rewrite.
- **`lib/`** — the shared plumbing every provider relies on:
  - `db.js` — all the SQLite reading/writing (Node's built-in `node:sqlite`, so there are
    zero external dependencies to install or go stale).
  - `status-writer.js` — turns the raw database contents into the single
    `data/status.json` snapshot, and this is where the app's "honesty logic" lives:
    - **Expired windows** — if a quota window's reset time has already passed but no
      fresh data has arrived yet, it's marked `expired` instead of showing a stale
      percentage as if it were current.
    - **Suspect/frozen detection** — if a provider's number hasn't moved for longer than
      `frozenAfterHours` (config, default 6) even though real usage is still happening
      elsewhere, it's flagged `suspect` and shown as "–%" rather than a misleadingly
      confident (but stuck) number.
    - **Hints** — when a provider is stale or suspect, `status.json` includes a short
      plain-English `hint` telling Anthony the fix (e.g. "run `claude` in Terminal once
      to refresh your login").
  - `notify.js` — fires native Mac notifications (via `osascript`) when a window crosses
    a configured threshold (default 80% and 95%), remembering per-window/per-threshold
    state so the same notification doesn't repeat until the window actually resets.
  - `http-server.js` — a small dependency-free web server (using Node's built-in `http`
    module) that answers the dashboard's API calls and serves the dashboard's and design
    system's static files. It binds only to `127.0.0.1` — it is not reachable from any
    other device, ever.
  - `rollups.js` — rolls raw events up into daily and hourly summaries (used by the
    History tab's charts and the peak-hours heatmap).
  - `jsonl-cursor.js` — tracks exactly how far each provider's local log files have been
    read, so re-scanning a file never double-counts events.
- **`advisor/`** — the "model advisor" feature: `features.js` extracts signal from a
  session (turn count, tool calls, files touched, etc.), `rules.js` is a plain data table
  of rules that classify a session as needing a cheap/mid/top-tier model, `classify.js`
  runs that over new sessions, `weekly-report.js` rolls verdicts into a weekly summary,
  and `enrich.js` back-fills detail for older sessions.

### `scripts/` — the tools that install and support the app

- **`claude-statusline.js`** — the Claude Code statusline hook (see the Setup Guide for
  what it does day-to-day); it's the workaround for Claude's official endpoint not always
  being reachable.
- **`install.sh` / `uninstall.sh`** — set up or remove the two background LaunchAgents and
  the `/Applications` copy of the menu bar app. (Full step-by-step detail, plus an honesty
  note about their review history, is in the Setup Guide — worth reading before relying
  on them blindly.)
- **`build-menubar.sh`** — compiles the Swift menu bar app and assembles it into a real
  `.app` bundle, using only Apple's free Command Line Tools (no Xcode required).
- **`launchd/`** — the two `.plist.template` files install.sh fills in and installs.

### `dashboard/` — the web app

A deliberately "buildless" web app: plain HTML/CSS/JavaScript files that a browser can run
directly, with no compile step, bundler, or framework to keep updated. `index.html` +
`app.js` + `lib.js` hold the shell and shared logic; `tabs/` has one file per tab
(Overview, Claude, Codex, Antigravity, History, Advisor) — Claude and Codex actually share
most of their rendering code (`tabs/provider-detail.js`) since their data shapes are so
similar. The one charting library used, uPlot, is vendored (copied into `dashboard/vendor/`)
rather than installed from the internet, so the app never depends on an external package
registry being reachable.

### `design/` — the visual design system

Every visual component (gauges, cards, chips, alert banners, the peak-hours heatmap, etc.)
lives here as an independent, standalone HTML file with its own CSS, following one rule:
**components live in `design/`, and the dashboard consumes them** — the dashboard's pages
link directly to `design/tokens.css` and `design/components/*/component.css` rather than
copying styles, so the live app and the design system can never quietly drift apart.
`design/index.html` is a gallery page listing every component with a Light/Dark/Auto theme
toggle. This folder is also kept in sync with a matching project on claude.ai's design
tool, so Anthony can review and request visual tweaks there without touching code.

### `menubar/` — the Swift menu bar app

A small native app (`menubar/Sources/AIUsageMenuBar/`: `main.swift`,
`StatusModel.swift`, `MenuBuilder.swift`) built with Swift Package Manager. It re-reads
`data/status.json` every 30 seconds and rebuilds the menu bar text and dropdown from
whatever it finds — including showing "–%" for suspect windows and the plain-English
`hint` text, matching the dashboard's honesty logic. If the file is missing, stale, or
malformed, it degrades to showing "AI –" rather than guessing.

### `data/` — everything the app collects, all local

`usage.db` (a SQLite database file — every individual usage event plus the daily/hourly
rollups), `status.json` (the current snapshot both UIs read), and a handful of log files
(`collector.log`, `launchd-collector.log`, `launchd-app.log`). This entire folder is
excluded from GitHub backups (`.gitignore` lists `data/`) since it's personal usage
history, not code — losing it would only cost history, not functionality.

### `tests/`

Thirteen test files under `tests/*.test.js` (144 tests total as of the last verified run)
covering the providers, the database layer, the status-writer's honesty logic, the
statusline hook, the advisor, and the dashboard's static-file serving. Run them with:

```
npm test
```

which runs Node's own built-in test runner (`node --test`) — no external testing library
needed.

---

## Where each provider's numbers actually come from

One honest paragraph each — full byte-level detail (exact file formats, endpoint shapes,
field names) lives in `docs/DATA-SOURCES.md`, which is worth reading before touching a
provider file.

**Claude.** The primary source is Anthropic's own official usage endpoint, read using the
same login token Claude Code itself stores in the Mac's Keychain — but that token only
gets refreshed when the `claude` command is actually run in Terminal, and this app is
never allowed to refresh it itself. When that token has gone stale, the app falls back to
a local snapshot file (`data/claude-ratelimits.json`) that gets updated automatically
every time Claude Code renders its status line during a session (see the statusline hook
above) — in practice, this fallback ends up being the primary source most of the time,
since Terminal logins happen less often than Claude Code sessions. Because that snapshot
can go stale between sessions, or (a real bug once observed) can get stuck reporting the
same fabricated numbers for hours, the status-writer actively checks for a window that
hasn't moved in `frozenAfterHours` and marks it "suspect" rather than trusting it blindly.

**Codex.** Numbers come from Codex's own local session log files (JSONL "rollout" files it
writes to disk as you use it) — there's no need for network access. Because Codex can have
several parallel sessions open at once, and the account-wide quota value only appears in
whichever session file most recently talked to OpenAI's servers, the provider scans every
session file modified within the last `scanHorizonHours` (48 by default) and picks
whichever one has the newest *embedded* timestamp inside the data itself — not just the
newest file-modified-time, which turned out to be unreliable when an idle session's old
file sorted "newer" by mtime than the actual active session.

**Antigravity.** Numbers come from the Antigravity IDE's own local status service — a
small RPC server the IDE itself runs on your Mac while it's open (discovered by looking at
running processes), with a fallback that reads a local cache database
(`state.vscdb`) directly for when the IDE isn't currently running. One quirk worth knowing:
the raw field is named `remainingFraction` and means exactly that — the fraction
*remaining*, not used — so the code must NOT re-derive or invert it; that was verified
three separate ways after an earlier mix-up.

Full gory detail — exact endpoint URLs, field names, and known quirks for all three
providers — lives in **`docs/DATA-SOURCES.md`**.

---

## How to change common things

- **Poll rates, alert thresholds, "how stale is too stale," Gemini** — all in
  `config/config.json`. No code changes needed for any of these:
  - `pollIntervals` — how often (in seconds) each provider is checked.
  - `alertThresholds` — the usage percentages (default `[80, 95]`) that trigger a Mac
    notification.
  - `providers.<name>.staleAfterMin` / `frozenAfterHours` / `scanHorizonHours` — the
    honesty-logic thresholds described above, tunable per provider.
  - `providers.gemini.enabled` — flip to `true` the day Gemini gets a verified data
    source; it's off today only because nothing reliable exists to read from yet, not
    because the code is missing.
- **Visual tweaks** — edit the relevant component in `design/`, check it in the
  `design/index.html` gallery (Light/Dark/Auto), and the dashboard picks it up
  automatically since it links those files directly.
- **Advisor rules** (when the app suggests a cheaper model would have worked) — it's a
  plain data table in `collector/advisor/rules.js`, not buried logic — each rule is a
  short predicate plus a plain-English reason string.

---

## How it was built

This app was designed and built by Claude (Anthropic's Claude Code), working from an
approved plan, using a team of specialized sub-agents for different pieces (for example:
one agent type for the storage/advisor engine and the Swift app, another for providers and
the dashboard, another for tests) with a lead agent reviewing and verifying everything
before it counted as "done." The living history of exactly what was built, in what order,
what broke and got fixed, and what's still left, is kept in `docs/PROGRESS.md` — read that
first when resuming work on this project. The original approved plan is in
`docs/PLAN.md`.
