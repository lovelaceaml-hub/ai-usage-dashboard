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
   anything itself — it just reads `data/status.json` every 30 seconds and shows three
   separate items (Claude, Codex, Antigravity), each with a small ring gauge.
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
      plain-English `hint` telling Anthony the fix. Since the Claude auto-refresh
      LaunchAgent shipped (2026-07-17), this hint text was softened to describe the
      automatic fix first, and only suggest running `claude` by hand as a last resort.
    - **Reset countdowns** — each window's `status.json` entry also carries
      precomputed `resetsFriendly` (e.g. "today 9:29 PM") and `resetsCountdown` (e.g.
      "in 2h 15m") strings, added 2026-07-17 so the Swift app and dashboard don't each
      need their own date-math — they just display these directly.
  - The exact shape of `status.json` — every field, what reads it, and the rule for
    changing it safely — is written down in **`docs/STATUS-CONTRACT.md`** (added
    2026-07-17), backed by `tests/status-contract.test.js` so a breaking rename fails
    `npm test` instead of quietly breaking the Swift app.
  - `notify.js` — fires native Mac notifications when a window crosses a configured
    threshold (default 80% and 95%), remembering per-window/per-threshold state so the
    same notification doesn't repeat until the window actually resets. *(2026-07-30: those
    threshold alerts are switched off at Anthony's request, and delivery moved from
    `osascript` to the menu-bar app via `notify-queue.js`.)*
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
- **`refresh-claude-auth.sh`** (added 2026-07-17) — the self-heal fix for Claude's login
  token going stale. It runs the real `claude` CLI with a throwaway one-word prompt
  (`claude -p "ok" --model haiku`) purely to make the CLI refresh its own Keychain OAuth
  token — this app is still never allowed to touch that token directly, it just triggers
  the one tool that's allowed to. It skips the work entirely if the token still has more
  than 5 hours of life left, so it's cheap to run often. Installed as a LaunchAgent (see
  below) that fires every 4 hours; also kickstartable on demand by the collector itself
  (`collector/lib/claude-auto-refresh.js`) the moment a Claude auth failure is detected,
  capped to once per hour so a genuinely revoked login can't cause a restart loop.
- **`install.sh` / `uninstall.sh`** — set up or remove the background LaunchAgents (now
  **three** of them, since the Claude auto-refresh agent was added) and the
  `/Applications` copy of the menu bar app. (Full step-by-step detail, plus an honesty
  note about their review history, is in the Setup Guide — worth reading before relying
  on them blindly.)
- **`build-menubar.sh`** — compiles the Swift menu bar app and assembles it into a real
  `.app` bundle, using only Apple's free Command Line Tools (no Xcode required).
- **`launchd/`** — the `.plist.template` files install.sh fills in and installs: one for
  the collector, one for the menu bar app, and one (added 2026-07-17) for the Claude
  auto-refresh script above.

### `dashboard/` — the web app

A deliberately "buildless" web app: plain HTML/CSS/JavaScript files that a browser can run
directly, with no compile step, bundler, or framework to keep updated. `index.html` +
`app.js` + `lib.js` hold the shell and shared logic; `tabs/` has one file per tab
(Overview, Claude, Codex, Antigravity, History, Advisor) — Claude and Codex actually share
most of their rendering code (`tabs/provider-detail.js`) since their data shapes are so
similar. (The unused `tabs/gemini.js` file was deleted 2026-07-17 — Gemini stays disabled
and never had a real tab wired up, so the dead file was just clutter.) The one charting
library used, uPlot, is vendored (copied into `dashboard/vendor/`) rather than installed
from the internet, so the app never depends on an external package registry being
reachable. As of 2026-07-17, gauges and bars also render a countdown chip (e.g. "Resets
in 2h 15m") next to each percentage, reading the precomputed `resetsCountdown` field from
`status.json` rather than computing it in JS. `lib.js`'s `escapeAttr` helper was also
removed this session as a duplicate of `escapeHtml` — one escaping helper now, not two.

### `dashboard/lane-planner/`: the Lane Planner page

A page inside this same dashboard, served by the same collector, for laying out a parallel
work plan by dragging model cards onto role slots and then writing the finished plan file.
The page and the collector's write endpoint share three plain modules rather than each
inventing their own copy of the rules:

- `catalog.js`: the list of model cards (id, label, runtime, provider, which pool keys in
  `status.json` gate that model, which roles it is allowed to fill, its available effort
  levels, and whether it is coordinator-only), the list of roles, the defaults (default
  reviewer, default completion reviewer, default hygiene line), and the built-in presets
  such as "Last run shape."
- `rules.js`: the warning checker. Given a layout and the live `status.json`, it returns
  the list of warnings (a slot's pool is full, a slot's pool is unknown, Opus 5 or Fable
  sitting in a work slot, a lane's writer and reviewer being the same model, and so on).
  Warnings are advisory only: the page never blocks Anthony from keeping a flagged choice,
  it only asks him to record why.
- `generator.js`: turns a finished layout into the actual Markdown, a brand new plan file
  in "New plan" mode, or a precise, surgical edit of just the setup line block under each
  matching `### Lane N:` header in "Update lanes" mode, leaving every other line (work
  orders, acceptance criteria, allowlist blocks) untouched.

Because the browser page and the collector's server-side write endpoint both import these
same three files, the warnings Anthony sees on screen and the plan text the server actually
writes can never quietly drift apart.

**The write fence.** The Lane Planner page can save files, including from Anthony's phone,
so the server enforces a narrow fence before it writes anything: the target path must
resolve (after following any symlinks) to somewhere under `/Users/anthony/Projects/docs/`
or under the `docs/` folder of exactly one other project folder under
`/Users/anthony/Projects/`; any path outside that fence, or any path containing `..`, is
refused with a 400 error. Inside that fence, the write endpoint still refuses, and the
folder picker still hides, the docs folders for OptimuMedicine, NEW OPTIMUMEDICINE,
Finances, and Family budget, because those projects carry a confidentiality boundary; the
deny list (`DEFAULT_DENY`) lives in `collector/lib/lane-planner-api.js` and can be extended
through `config.json` under `lanePlanner.fence.deny`. The endpoint will not silently
overwrite a file that already exists: a save request must carry the exact SHA-256 checksum
of that file's last-seen contents, and if the file has changed since, the server refuses
with a 409 error and sends back a fresh preview instead of guessing which version is
right. When the request also
seeds a new record tree, the server runs `/Users/anthony/.claude/scripts/new-run-tree.sh`
directly with checked arguments (never by building a shell command string), so a stray
character in a title can't turn into an unintended command.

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
`StatusModel.swift`, `MenuBuilder.swift`, `MenuRowViews.swift`) built with Swift Package
Manager. It re-reads `data/status.json` every 30 seconds and rebuilds its display from
whatever it finds — including showing "–%" for suspect windows and the plain-English
`hint` text, matching the dashboard's honesty logic. If the file is missing, stale, or
malformed, it degrades to showing "AI –" rather than guessing.

**Menu-bar redesign (commit `8ea58e2`, 2026-07-17): one `NSStatusItem` per provider.**
Instead of a single combined status item, `MenuBuilder.swift` now creates and manages
three independent `NSStatusItem`s — one each for Claude, Codex, and Antigravity — so
they can be reordered independently (macOS lets a user ⌘-drag separate status items;
it can't reorder pieces of one combined item). Each item's button shows the provider's
short label plus a ring-gauge `NSImage` drawn by a new `RingGauge` enum, which renders a
clockwise-filling circular arc and colors it green (under 70%), amber (70–90%), or red
(90%+) based on that provider's busiest window (Antigravity uses the Gemini bucket,
matching the rest of the app).

Click routing is handled per-button by inspecting `NSApp.currentEvent`: a left-click
opens that provider's own app by bundle identifier (`com.anthropic.claudefordesktop` for
Claude, `com.openai.codex` for Codex — the ChatGPT desktop app, which is where Codex
lives — and `com.google.antigravity` for Antigravity), using
`NSWorkspace.shared.open(...)`. A right-click (or Control-click) instead shows that
provider's detail menu, built by `MenuRowViews.swift`'s `ProviderCardView` — the same
colored usage bars + reset-countdown pills per window used in the previous session's
card design — followed by the three shared actions: Open Dashboard (⌘D), Refresh now,
and Quit AI Usage (⌘Q), which tears down all three status items together since they
belong to one process. Since the compact combined title (e.g. `C 89% ↻2h48m`) no longer
exists, each item's own short label plus its ring conveys the same "how full, how
urgent" information at a glance.

### Menu-bar rings drain, Claude tracks the 5-hour window, maxed countdown, reset pop-ups (commit `bc2c32b`, 2026-07-17)

Five related changes, all in service of "the ring should answer 'how much do I have
left,' not 'how much have I burned'":

- **Rings now show remaining, not used.** `RingGauge` in `menubar/Sources/AIUsageMenuBar/MenuRowViews.swift`
  is fed `remaining / 100` (previously `used / 100`), and a new `MenuTheme.remainingColor`
  helper colors it by how much is left: green above 50% remaining, amber at 50% or less,
  red at 20% or less. The ring itself still draws as a clockwise arc; only what it's filled
  *with* changed (remaining instead of used) and the color thresholds now key off remaining
  instead of used.
- **Claude's ring now tracks the 5-hour window specifically.** `MenuBuilder.primaryWindow`
  used to pick whichever window (5-hour or weekly) had the highest utilization; for the
  `claude` key it now explicitly prefers the `five_hour` window if present, falling back to
  the old "busiest window" logic only if `five_hour` is missing. Codex and Antigravity are
  unaffected — Codex still uses its own single account-wide window, Antigravity still uses
  the Gemini bucket.
- **Maxed-out countdown.** New `bindingMaxedWindow` + `compactCountdown` logic in
  `MenuBuilder.swift`: when a provider's binding window (the one that actually determines
  whether you can use the service — Weekly if Weekly is maxed, else 5-hour) is at ~100%
  used, the status item's title switches from a percentage to a short countdown like
  "Claude 4d" instead. This picks the window that actually gates usage, not just whichever
  resets soonest.
- **Right-click now scopes to one provider.** `rebuildDetailMenu(_:only:)` (renamed/extended
  from the old all-providers builder) now takes an `only:` parameter and builds a detail
  menu containing just the clicked provider's card, instead of assembling all three
  providers' cards into one dropdown. Left-click behavior (open that provider's app) is
  unchanged.
- **Reset notifications.** `collector/lib/notify.js` gained `checkResetNotifications`,
  called from `main.js`'s `refreshStatus` cycle alongside the existing 80%/95% threshold
  check. It compares each provider's current "binding" maxed state against a new SQLite
  table, `reset_arm` (added to `collector/lib/schema.sql`): a row is written ("armed") the
  moment a provider's binding window becomes maxed, and when that same window is later
  seen no-longer-maxed (i.e. it actually reset), the arm is cleared and a one-time macOS
  notification fires — "‹Provider›'s ‹Window› limit has reset — you're good to go."
  *(Superseded 2026-07-30: Anthony wants a ping on EVERY rollover of Claude's 5-hour and
  weekly and Codex's weekly, not only maxed ones. That path is `checkEveryWindowResets`
  with the per-window `reset_arm_window` table, selected by
  `notifications.resetPingMode: "every"`. The maxed-only behaviour described here is
  still available as `"maxed"`.)* A provider that supplies a window length must advance by
  a substantial fraction of that window before this path accepts a new reset boundary;
  this rejects an unused quota's rolling “resets in N days” estimate. Keying off the *binding* window (not just any window resetting) means a
  5-hour reset while the Weekly limit is still maxed correctly does NOT fire a pop-up,
  since the provider still isn't usable. The whole feature is gated by a new config key,
  `notifications.notifyOnReset` (`config/config.json`) — set to `false` to disable without
  touching code. New `tests/notify.test.js` (213 lines) covers the arm/clear/fire logic;
  total test count is now **178**.

### Right-click card gains "This week by model" (commit `3a267b0`, 2026-07-17)

The right-click detail card now shows, below its limit bars, each model's token usage
for the current weekly period:

- **`collector/lib/db.js`** gained `weeklyModelTotals(db, provider, sinceDay)` — a small
  SQL query over the existing `daily_rollups` table (`SUM(input)+SUM(output)` grouped by
  `model`, for rows on or after a given local day), mirroring the style of the other
  history queries already in that file.
- **`collector/lib/status-writer.js`** gained `computeWeeklyModels(db, name, state, now)`,
  called from `buildStatus` to fill a new `providers.<name>.weeklyModels` array. It first
  works out the cutoff day via `weeklyWindowCutoffDay` — the provider's own weekly limit
  window's `resetsAt` minus 7 days (Claude's `seven_day` window, Codex's `secondary`
  window), so "this week" always lines up with that provider's real weekly reset rather
  than a plain rolling week. If no weekly window with a `resetsAt` exists (for example
  Claude's statusline-fallback source, which can report windows with a null `resetsAt`),
  it falls back to a rolling 7-days-ago from now.
  - For **Codex**, the seven catalog rows (`GPT-5.6 Sol`, `GPT-5.6 Terra`, `GPT-5.6
    Luna`, `GPT-5.5`, `GPT-5.4 Mini`, `GPT-5.3 Codex Spark`, and `Internal auto review`)
    are always included, independently, with 0 tokens when unused this week. Unknown
    raw ids remain separate rows; nothing is folded into `"Other"`.
  - For **Claude**, whatever models actually have rows are listed, biggest-first.
  - **Antigravity** has no `daily_rollups` rows (no per-request stream), so this is
    always `[]` — same as any db error, which is swallowed defensively so a broken
    per-model breakdown can never block `status.json` from being written.
  - Model names are formatted with a ported copy of the dashboard's `formatModelName`
    (`claude-opus-4-8` → "Opus 4.8", etc.) so the menu bar shows the same friendly names
    the dashboard does.
- **Swift side**: `StatusModel.swift`'s `Provider` struct gained `weeklyModels:
  [WeeklyModel]` (decoded straight off the new JSON field), and
  `MenuRowViews.swift`'s `ProviderCardView` renders a new "This week by model" section
  underneath the existing limit-window bars — one small usage bar plus a token count
  (via `StatusHelpers.formatTokens`) per model, in whatever order the array arrives in
  (already sorted server-side).
- **`docs/STATUS-CONTRACT.md`** got a new `weeklyModels` row in the per-provider fields
  table, and `tests/status-contract.test.js` asserts it's always an array (and `[]` when
  no db is passed in, which is the shape test's own setup).
- New `tests/weekly-models.test.js` covers the Codex named-set/Other-folding/sort
  behavior, the Claude friendly-name/sort behavior, the weekly-cutoff-day logic
  (including honoring an explicit `resetsAt`), Antigravity's empty array, and the
  no-db-provided case. Total test count: **184** (up from 178).

### Independent model catalog and turn metrics (2026-08-03)

Model names now come from `collector/lib/model-catalog.js`, which is shared by the
collector's status writer and mirrored by `dashboard/lib.js`. Raw ids remain in
`usage_events` and `turn_metrics`; only the display label is translated. This keeps
historical records accurate while making the seven intended Codex rows stable in the
dashboard and menu-bar card, including rows with zero use.

The new `turn_metrics` table stores one upserted record per provider and turn. Codex
reads effort and service tier from `turn_context`/`thread_settings_applied`, then reads
completion time and first-token time from `task_complete`. Output tokens per second are
calculated from output tokens and the measured generation interval. Claude contributes
the effort, native speed mode, and output tokens present in its usage object; its local
records currently do not expose numeric turn timings. Antigravity stays explicitly
unsupported because it has no per-request stream.

`GET /api/performance?days=30&provider=codex` returns the grouped measurements. The
Codex and Claude provider tabs render the same data as an Effort and speed table, while
the menu-bar tooltip adds a compact latest-turn summary. `node collector/main.js
--backfill` replays existing local transcripts once, guarded by the
`turn_metrics_backfill_v1` metadata key, so the maintenance command is safe to repeat.

### `data/` — everything the app collects, all local

`usage.db` (a SQLite database file — every individual usage event plus the daily/hourly
rollups), `status.json` (the current snapshot both UIs read), and a handful of log files
(`collector.log`, `launchd-collector.log`, `launchd-app.log`). This entire folder is
excluded from GitHub backups (`.gitignore` lists `data/`) since it's personal usage
history, not code — losing it would only cost history, not functionality.

### `tests/`

Test files under `tests/*.test.js` (429 tests total as of the latest verified run — up from
184 after adding independent catalog, performance, backfill, API, and menu-bar coverage)
cover the providers, the database layer, the
status-writer's honesty logic, the statusline hook, the advisor, and the dashboard's
static-file serving. Run them with:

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
gets refreshed when the `claude` command is actually run, and this app is never allowed
to refresh it itself. Until 2026-07-17, that meant Anthony had to occasionally run
`claude` in Terminal by hand to keep this working; now a small scheduled helper
(`scripts/refresh-claude-auth.sh`, run automatically every 4 hours by its own
LaunchAgent, and also triggerable on-demand by the collector the moment it hits an auth
failure) runs the real `claude` CLI for him in the background, so the token should stay
fresh with no action from Anthony at all. When the token has gone stale anyway (or the
auto-refresh is disabled via its config kill-switch), the app falls back to a local
snapshot file (`data/claude-ratelimits.json`) that gets updated automatically every time
Claude Code renders its status line during a session (see the statusline hook above).
Because that snapshot can go stale between sessions, or (a real bug once observed) can
get stuck reporting the same fabricated numbers for hours, the status-writer actively
checks for a window that hasn't moved in `frozenAfterHours` and marks it "suspect" rather
than trusting it blindly.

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
(`state.vscdb`) directly for when the IDE isn't currently running (its on-disk format
changed 2026-07-17 — the decoder now follows one more layer of nesting to still find the
data). One quirk worth knowing: the raw field is named `remainingFraction` and means
exactly that — the fraction *remaining*, not used — so the code must NOT re-derive or
invert it; that was verified three separate ways after an earlier mix-up. As of
2026-07-17, the two quota pools (Gemini; Claude+GPT) are shown Gemini-first rather than
alphabetically, since that's the pool Anthony wants front-and-center — and a closed-IDE
cached reading is no longer wrongly treated as "stale," since Antigravity's quota simply
doesn't change while the app isn't running.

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
  - `providers.claude.autoRefresh.enabled` — the kill-switch for the 2026-07-17
    auto-refresh helper described above; set to `false` to fully disable it.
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
