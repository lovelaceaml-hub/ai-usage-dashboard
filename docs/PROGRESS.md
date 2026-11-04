# Project status — updated 2026-08-07: Claude is back on live OAuth numbers

> Historical session log, last written 2026-08-07. Current status is in
> [HANDOFF.md](HANDOFF.md).

## Eighteenth session (2026-08-07): a duplicate Keychain item was hiding the login

**The symptom:** Anthony asked why Claude's usage had stopped working when it used to, and
wondered whether something had broken it while Antigravity was working in the repo.

**It was not Antigravity, and it was not Claude Code.** The seventeenth session concluded
that Claude Code 2.1.223 had stopped storing its login where this app could read it, filed
`data/anthropic-keychain-bug-report.md` against Claude Code, and rewired the provider around
the loss. That conclusion was wrong. The login was in the Keychain the entire time, valid,
refreshing normally.

**The actual cause: a Keychain service name does not identify one item.**

| service | account | contents | created |
|---|---|---|---|
| `Claude Code-credentials` | `unknown` | `mcpOAuth` only | **2026-08-05 20:20 PDT** |
| `Claude Code-credentials` | `anthony` | `claudeAiOauth` + `mcpOAuth` | 2026-04-28 (still updating) |

On 2026-08-05 an MCP OAuth flow wrote a **second item under the same service name**. Every
Keychain read in this repo — three in `scripts/refresh-claude-auth.sh`, one in
`collector/main.js` — used `security find-generic-password -s <service> -w` with **no
`-a <account>`**. That returns exactly one match, and it returned the MCP-only one. Worse,
`listKeychainServices()` collapsed results into a `Set` of service *names*, so the duplicate
was invisible to the sweep that was supposed to catch exactly this.

The evidence that settles it, gathered before changing anything: reading the entry with
`-a anthony` returns `claudeAiOauth` with a live `accessToken`, `refreshToken`,
`subscriptionType: max`; and that token returns **HTTP 200** from
`https://api.anthropic.com/api/oauth/usage`. The dashboard was showing a frozen weekly 26%
while the API reported **37%**.

**The fix.**

1. `readKeychain(service, account)` (`collector/main.js`) passes `-a` when an account is
   known.
2. `listKeychainServices(prefix)` → `listKeychainEntries(prefix)`, returning
   `{service, account}` **pairs**, parsed per `keychain:` block so the two are correctly
   paired. Still attribute-only (`dump-keychain` without `-d`), so it still cannot raise a
   Keychain prompt.
3. `resolveOauth()` (`collector/providers/claude.js`) sweeps entries, not names, and orders
   them with `rankKeychainCandidates()`: exact service before hashed siblings, `$USER`'s
   account before any other. That ranking is what keeps the sweep cap small (3 → 6) on a Mac
   with 56 matching entries — the real login lands in the first read or two.
4. `claude_creds()` (`scripts/refresh-claude-auth.sh`) does the same for the refresher:
   take the bare lookup only if it actually contains `claudeAiOauth`, otherwise walk the
   accounts under that service, `$USER` first. Secrets are piped, never logged or written.
5. The "a running CLI owns the refresh, skipping" branch now calls `write_state_ok` before
   exiting. Reaching it proves the Keychain read succeeded *and* the token has life left, so
   staying silent there is what let a stale `"authenticated":null` sit on disk for hours
   after the login became readable again.

**Verified end to end:** collector restarted → log reads
`claude: using Keychain entry "Claude Code-credentials" (account "anthony")` →
`status.json` flips to `source: oauth_api`, `error: null`, `stale: false`, weekly **37%**,
no `suspect` flags. Refresher re-run → `claude-auth-state.json` = `authenticated: true`.
**Tests 260 → 262**, all green, including a regression test that reproduces the exact
shadowing (MCP-only entry first under the shared service name) and would fail against the
old service-name-only lookup.

**Left alone deliberately:** the `unknown` Keychain item still exists and still holds a real
MCP server token — deleting it would break that MCP server's login, and the code no longer
cares that it is there. The 64 MB `data/usage.db.corrupt-*` file is dead weight from an
older recovery; the live `usage.db` passes `PRAGMA quick_check`.

**The lesson worth keeping:** the seventeenth session's diagnosis was thorough, specific, and
wrong, because it asked "which service name?" and never "which account?". It then wrote that
conclusion into a bug report, two docs, and the provider's design. When a credential
"disappears", enumerate the *identity* of every candidate entry before concluding the
platform moved it.

## Seventeenth session (2026-08-06): three sessions were fighting over one file

**The symptom:** Claude's usage stopped tracking Anthony's actual use. The menu bar showed
a number that jumped around and mostly read 0% while he was working through Opus all
morning.

**What was actually happening.** Sampling `data/claude-ratelimits.json` every five seconds
showed it flipping between *three* different readings, each with a different 5-hour window:

```
09:46:51Z  five_hour=19%  resets 02:40Z   <- that window ended 7 hours earlier
09:47:21Z  five_hour= 0%  resets 12:40Z   <- the window actually running
09:47:47Z  five_hour=19%  resets 07:40Z   <- that window ended 2 hours earlier
```

Every Claude Code session renders the statusline with the rate-limit numbers *it* last saw,
and several sessions run at once. Idle ones keep re-rendering figures that froze hours ago.
`snapshotRateLimits()` ended with `Object.assign(merged, normalized)` — last writer wins —
so whichever session rendered most recently owned the file, and the collector (polling every
three minutes) sampled that lottery.

**Fix:** two facts make a correct choice possible without knowing which session is freshest.
Usage only ever rises inside a window, and every reading carries its window's reset time. So
`chooseReading()` in `scripts/claude-statusline.js` now rejects a reading whose window has
already ended, prefers a newer reset boundary, and within one boundary keeps the higher
number. A reading it refuses keeps its original `capturedAt`, so the collector's freeze
detection still sees a number that has genuinely stopped moving. A 6-hour pin limit means
nothing can be defended forever — a quota top-up still gets through. After the fix the file
held **one** payload across two minutes of sampling instead of three.

The statusline text Anthony sees in his own prompt now also prints the merged figure rather
than that session's private one, so the prompt and the dashboard agree.

**Three alarms that should have caught this had all failed, and each is fixed:**

1. **`refresh-claude-auth.sh` had been deferring since 02:17Z.** Its concurrency guard skips
   whenever a standalone `claude` CLI is running, unless the token is nearly dead —
   `REMAINING_MS < LAST_RESORT_MS`. When the Keychain entry has no readable `expiresAt`,
   `REMAINING_MS` is *empty*, so that test was false and it skipped every single cycle. It
   also stopped writing `claude-auth-state.json`. An unreadable expiry now means "these
   credentials are broken, a running CLI cannot fix them either" and the script stops
   deferring.
2. **A stale state file was silencing the auth alert.** `claude-auth-state.json` was frozen
   at `{"authenticated":true,"checkedAt":"2026-08-05T22:32:07Z"}` — eleven hours old,
   because of (1) — and `tryStatuslineFallback()` treated any non-`false` state as proof the
   session was fine. So a live "no OAuth token" failure produced `authFailed: false` and
   `checkAuthNotifications()` never fired. That file may now *sharpen* a failure, and may
   excuse one only while it is fresh (`providers.claude.authStateTrustMinutes`, default 15,
   enough to ride out a normal renewal). It can no longer bury one.
3. **The Keychain service name was a constant, and it had moved.** Diagnostics added to the
   provider answered it in one restart: `Claude Code-credentials` and all **54** of its
   `-<hash>` siblings contain only `mcpOAuth` — MCP server logins. Not one holds a
   `claudeAiOauth` block.

> ⚠️ **Point 3 above is WRONG, and the two paragraphs that followed it here were wrong
> too — corrected in the eighteenth session (2026-08-07); see that entry.** The
> `-<hash>` siblings really do hold only `mcpOAuth`. But the *main* service name had a
> **second item under a different account**, and that one held the real login all along.
> The diagnostic only ever asked "which **service**?", never "which **account**?", so it
> could not see it. The OAuth path was never lost. Left in place, struck through, because
> a confident wrong diagnosis is the thing worth remembering.

**So the OAuth path is gone, and the important part is not pretending otherwise.** Anthony
is signed in perfectly well — every session in this repo proves it. Telling him "your
sign-in expired, run /login" would be a false alarm, and with fix (2) in place that is
exactly what would have fired. `ProviderError` now carries `credentialsUnreadable`, and:

- no login anywhere → `credentialsUnreadable`, **no** `authFailed`, no pop-up, no refresher
  kickstart (it would burn a CLI call to fix nothing), and an honest hint that only appears
  if the snapshot actually goes stale;
- a login that exists and is expired or refused → unchanged, still a real auth failure with
  the `/login` instruction.

`resolveOauth()` still looks for a working entry first — the configured name, then up to
three siblings, capped deliberately because opening a Keychain entry can raise an approval
prompt and a sweep of 54 would be a wall of them. `providers.claude.keychainService` pins
the name if it ever moves somewhere readable again.

**Net effect:** the numbers come from the snapshot Claude Code itself writes on every prompt
— which is live, correct, and updates every 60 seconds — and the app no longer flips between
dead windows, no longer claims a healthy sign-in is expired, and no longer runs an hourly
refresher that cannot help.

**Also fixed:** two tests in `tests/statusline.test.js` ran the statusline script *without*
`CLAUDE_STATUSLINE_DATA_DIR`, so `npm test` overwrote the real
`data/claude-ratelimits.json` with fixture values. One test in `tests/claude-provider.test.js`
read it too. Both now use isolated temp dirs.

**Tests: 243 → 258**, all green.

## Sixteenth session (2026-08-06): mobile access & responsive layout

1. **Tailscale serve for phone access:** Enabled background Tailscale serve on port 8990 (`/Users/anthony/.local/bin/tailscale serve --bg --https=8990 http://127.0.0.1:8990`). The app remains locally hosted on Anthony's Mac so it can collect local raw log files, but is now accessible from his iPhone over Tailscale at `https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990`. Verified via `curl -I -k` returning HTTP 200 OK.
2. **Mobile responsive web layout:** Added comprehensive CSS rules to `dashboard/style.css` (`@media (max-width: 768px)` and `@media (max-width: 400px)`):
   - Horizontal touch scrolling for tab navigation (`.tb-list`).
   - Collapsing 2-column card & overview grids into single-column phone layouts (`.dash-grid`, `.dash-grid--2`).
   - Touch-friendly control sizing (`hist-search-input`, `dash-select`, buttons min-height 36-40px).
   - Touch-scrollable containers for session and performance data tables (`.sr-table`, `.hist-table-wrap`, `.perf-scroll`).
3. **Documentation & Repo updates:** Updated `README.md` and `docs/HANDOFF.md` in `ai-usage-dashboard` and the master index `/Users/anthony/Projects/README.md`. Committed and pushed to GitHub (`lovelaceaml-hub/ai-usage-dashboard` and `lovelaceaml-hub/projects-index`).

## Fifteenth session (2026-08-05): why Claude's numbers keep disappearing

**The recurring failure, named at last.** Claude's numbers going blank has always had
one cause: the Claude Code OAuth session dies, and nothing tells Anthony. On
2026-08-04 at 01:40 UTC the session died and the dashboard sat frozen for twenty hours
before he noticed and asked about it. That is not a new bug each time — it is the same
outage, invisible each time.

What the Keychain actually held on 2026-08-05: a `Claude Code-credentials` record with
`expiresAt: 0` and **an empty refresh token**. No script can renew that; only a human
signing in fixes it. Meanwhile `refresh-claude-auth.sh` ran once an hour, spent a CLI
call, got exit 1, and wrote `will retry next cycle` into a log nobody reads — twenty
times. The daemon, the menu bar, and the dashboard all knew (`authFailed: true`), and
all of them expressed it as **`–%`**, which reads as "broken", not "sign in".

Three changes, all live and verified on this Mac:

1. **The outage speaks up.** New `checkAuthNotifications()` in `collector/lib/notify.js`,
   wired into `main.js`'s `refreshStatus`. Fires a Heads Up dialog the moment a provider
   reports `meta.authFailed`, then re-nags every `notifications.authAlertCooldownHours`
   (default 6) until it is fixed. Dedupe state reuses `notify_state` under the key
   `auth:<provider>`; `armed_resets_at` holds the outage's identity (the last good
   reading), so a *different* outage re-fires immediately instead of waiting out the
   cooldown, and recovery clears the row. Kill-switch:
   `notifications.notifyOnAuthFailure`. New `tests/auth-notify.test.js` (5 tests).
2. **The instruction is now a real command.** The old hint said to run `claude login` —
   there is no such subcommand, so following it literally starts a session with the word
   "login" as the prompt and fixes nothing. Every surface now says: open Terminal, run
   `claude`, then type `/login`. (`status-writer.js` `providerHint` + the menu-bar
   tooltip clause; `dashboard/tabs/provider-detail.js` keys its warning banner off
   `/login` instead of the old string.)
3. **The refresh script stops pretending.** It now reads `refreshToken` out of the
   Keychain first. Empty or absent → log "needs a sign-in", write the failed state, exit;
   no CLI call, no hourly "will retry" that never could. New test in
   `tests/claude-auth-recovery.test.js`, whose fake Keychain now carries a refresh token
   like the real one does.

**Also fixed: four time-bomb tests.** `tests/notify-refill.test.js` pinned its window
boundary to `2026-08-05T05:24:52Z` but let `now` be the real clock, so every refill test
passed until that instant and failed silently forever after — they were already red when
this session started. They now pass an explicit `now`. Suite: **239 tests, all passing**
(was 234 with 4 red).

### Why the refresh chain broke in the first place (same session, second pass)

The alert above makes the outage visible; this makes it rarer. Reading the refresh log
back, the failure has a clear shape. Claude's refresh token is **single-use and
rotating** — each renewal spends the old one and issues a new one, and the replacement
only exists once the CLI writes it to the Keychain. Kill `claude` in between and the old
token is spent, the new one never landed, and the session is dead for good. The log
shows three runs killed at the old 120-second limit (exit 143) in the hours before the
session died at 01:40 on 2026-08-04.

So the timeout was the hazard, not the safeguard. Two changes:

- **`REFRESH_TIMEOUT_SECS` 120 → 600.** A working refresh takes about 7 seconds. The old
  limit was short enough to land on slow-but-live runs, at the exact moment when killing
  costs the whole session.
- **The refresh no longer starts Anthony's MCP servers** (`--strict-mcp-config
  --mcp-config '{"mcpServers":{}}'`). A token renewal has no use for ~15 servers, several
  of which want an interactive OAuth that a launchd context cannot do — a server that
  never comes up is what pushed those runs into the timeout. Note `--bare` looks like the
  right tool here and is not: it never reads the Keychain, so it cannot renew anything
  (verified — it answers "Not logged in · Please run /login" with a perfectly valid
  session on disk).

**The failure that is still unexplained, and now self-documenting.** Separate from the
timeouts, the CLI also exited 1 on many runs while the session was perfectly valid, and
none of them can be diagnosed after the fact — the invocation sent stdout and stderr to
`/dev/null`. It now writes to a scratch file and, on failure, logs the last 300
characters as `CLI said: …`, with `sk-ant-*` and any 40+ character token-shaped run
masked first (the script itself lives in a public-to-Anthony GitHub repo; the scratch
file is under the gitignored `data/` and is deleted on exit). The next occurrence will
name itself. Covered by a test asserting both the message and the masking.

**The floor nobody can raise:** `refreshTokenExpiresAt` sits 30 days out (2026-09-04 as
of this session). Successful refreshes roll it forward, so in normal use it never
arrives — but a Mac left off or asleep past that date needs a manual `/login`, and no
amount of local engineering changes that. Editing the Keychain by hand cannot help
either: only Anthropic can mint a valid refresh token, and `expiresAt: 0` is the symptom
of a spent one, not the cause.

**Still true, and worth saying plainly:** this daemon must never refresh the OAuth token
itself. Only the official CLI owns that. When the refresh token is gone the dashboard
cannot self-heal, and the correct behavior is exactly what it now does — say so, loudly,
with the keystrokes.

## Fourteenth session (2026-08-03): standard model names and independent usage metrics

The Codex usage catalog now shows every intended model independently, using the exact
interface labels **GPT-5.6 Sol**, **GPT-5.6 Terra**, **GPT-5.6 Luna**, **GPT-5.5**,
**GPT-5.4 Mini**, **GPT-5.3 Codex Spark**, and **Internal auto review**. Raw model ids remain
in SQLite for historical accuracy; known ids never fall into `Other`, and zero-use catalog
rows stay visible. Unknown future ids remain separate and are labeled as unknown.

The new `turn_metrics` table records local measurements when a provider exposes them:
reasoning effort, native speed mode, time to first token, output tokens per second, turn
duration, and output tokens. The dashboard's provider tabs show the full table; the menu-bar
tooltip shows a compact latest-turn summary. Claude's local records currently provide effort,
speed mode, and output tokens but not reliable numeric turn timings, so those cells remain
blank rather than being guessed.

Existing Claude and Codex transcripts were replayed with `node collector/main.js --backfill`.
The `turn_metrics_backfill_v1` guard makes the operation safe to repeat. The default Codex
configuration keeps the app local-only (`networkFallback: false`).

**Verification:** `npm test` passed **233/233**; the Swift release build passed; the installer
passed and the LaunchAgents are running. Live `/api/performance` checks returned HTTP 200 for
both Claude and Codex, with the seven independent Codex rows present and GPT-5.5/GPT-5.4 Mini
visible at zero use.

---

# Project status — updated 2026-07-31: reset pings are dialogs now, and reset times are visible

## Thirteenth session (2026-07-31): click-OK dialogs, visible reset times, surprise refills

Anthony asked for three things: a pop-up he has to click OK on instead of a banner that
fades; reset **times** visible in the menu bar; and a warning in the dashboard when a reset
is under an hour away. He also asked whether the "random resets that are just gifted to us"
by Codex would be caught — which turned out to expose a real gap.

**Test count 209 → 228** (`npm test`), plus 12 Python tests in `~/Projects/heads-up`.

### 1. Reset pings are now click-OK dialogs

New sibling project **`~/Projects/heads-up`** (private repo `lovelaceaml-hub/heads-up`): a
tiny `LSUIElement` app that drains `~/Automation/alerts/pending/*.json` and shows one
`NSAlert` per request, plus a `/usr/bin/python3` command at `~/.local/bin/headsup`. No
LaunchAgent — it launches on demand and quits when idle. Its own docs explain why it isn't
`osascript` (attribution to Script Editor; `-1743` from a LaunchAgent; the hand-rolled shell
quoting in four existing notifiers).

Here, `notify.js` gained `firePopup()` and a third delivery mode. `notifications.delivery`
is now `"popup"`, and the chain falls through popup → banner queue → osascript, so a ping
that can't be delivered loudly is still delivered quietly. `resetPing()` builds the message
once in two shapes — one sentence for a banner, a title/body split for a dialog — and both
reset call sites use it.

**Live-fired twice end to end**, both acknowledged by Anthony: the collector detected a
rewound `reset_arm_window` rollover, `headsup` queued it, the app showed the dialog, and
`~/Automation/alerts/history.jsonl` recorded `"outcome":"acknowledged"`.

**One bug this found, worth remembering:** `open -a` does not return until the app finishes
launching, and Heads Up shows a modal the instant it launches — so `open` blocked for as long
as the dialog was up, `execFileSync` hit its 5s timeout, and the collector logged "popup
failed" and sent a **duplicate banner** for an alert already on screen. Fixed in `headsup`
(detached `Popen`), with a regression test. Only a real end-to-end run could have caught it.

### 2. Surprise ("gifted") refills — a genuine gap, now closed

Tracing Anthony's question: `checkEveryWindowResets` never reads `window.utilization` at
all. It compares reset instants, full stop. So a refill that **restarts the window** fires
(confirmed in real history: Codex 78% → 0% with `reset_at` moving Aug 5 → Aug 6), but a
refill that only credits quota back **inside the current window** fires nothing at all.

New `checkSurpriseRefills()` + `refill_arm` table (`CREATE TABLE IF NOT EXISTS`, no
migration). Fires only when all four hold: usage fell from ≥ `dropFrom` (50) to ≤ `dropTo`
(5); both reset times are known; the instant is unchanged within the existing 5-minute
tolerance; **and that instant is still in the future**.

That last condition was added because three existing maxed-mode tests failed — correctly.
A window whose usage drops to nothing *after* its boundary has passed is an ordinary
rollover whose provider hasn't published the new boundary yet, not a gift. Without the
condition it double-fired with the wrong wording.

**Backtested against 11,109 real `limit_snapshots` rows over 14 days: 0 would-fire.** All 35
large drops in that period were ordinary rollovers the existing check already handles. The
detector is silent on everything observed so far, which is the intended posture.

### 3. Reset times in the menu bar

`status.json` already shipped `resetsFriendly` ("today 7:29 PM") and `resetsCountdown`
("in 5d 3h") per window, and Swift already decoded both — **no collector work was needed**.
The gaps were all render-side:

- The card pill showed a countdown only. Each window row now has a second line, `Resets
  today 8:15 PM`, mirroring the dashboard's `.lg-bar` footer. `MenuTheme.rowHeight` 28 → 42
  with a new `rowGaugeHeight` (24) for the gauge band. A single wide pill was tried first
  and rejected: at 340pt wide it squeezed the usage bar to ~11pt.
- The tooltip named a reset **only when a window was ≥ 99.5% maxed**, so Claude at 97% said
  nothing. It now always reports the ring window's reset, and calls out a *different* maxed
  window separately.
- Deleted the dead `tooltip(name:display:provider:stale:)` (never called; the only consumer
  of `resetsFriendly`) and the private `compactCountdown`, which emitted one unit ("5d")
  while the collector emitted two ("in 5d 3h") — both were live and disagreed.
- Tooltip composition moved to `TooltipText.line` in `StatusModel.swift` so it can be
  exercised without a status item. Verified by compiling `MenuRowViews.swift` +
  `StatusModel.swift` against a scratch `main.swift` that renders `ProviderCardView` to PNG
  and asserts four tooltip strings — the menu itself was never clicked, since driving
  Anthony's mouse is off-limits.

### 4. "Resets within the hour" in the dashboard

`RESET_SOON_MS` (60 min) and `resetUrgency()` in `dashboard/lib.js`. The existing countdown
chip gains `data-urgency="soon"` and switches to the warning tokens; the Overview ring's
reset line does the same; and any window under the threshold adds an `info` banner to the
existing `.dash-alerts` stack. A maxed window resetting in 20 minutes deliberately shows
*both* its critical alert and the reset-soon banner — "you're out, and it's nearly over".

Verified by serving the real dashboard on a scratch port against a doctored `/api/status`
(nothing was within the hour at the time) and screenshotting light and dark.

## Twelfth session (2026-07-30): 80%/95% alerts off, reset pings per window

Anthony first asked to get rid of the notification script, then narrowed it: he wants
**only** the "limit has reset" ping. No code was deleted — notifications are now gated by
three config keys under `notifications` in `config/config.json`:

- `enabled` (master, `true`) — `false` silences everything.
- `notifyOnThreshold` (**`false`**) — gates `checkAndNotify`, the 80%/95% warnings.
- `notifyOnReset` (`true`) — gates `checkResetNotifications`, the "you're good to go" ping.

Each key defaults to ON when absent, so `tests/notify.test.js` and the rest of the suite
are unaffected (184/184 passing). Verified by calling both functions with `db = null`:
`checkAndNotify` returns at the gate, `checkResetNotifications` proceeds to the DB — i.e.
exactly one path is live. Collector restarted via `launchctl kickstart -k`.

`osascript` delivery was exercised directly (exit 0) since **`POST /api/test-notification`
returns `{"error":"not built yet"}`** — the route exists in `http-server.js:497` but no
`hooks.onTestNotification` is ever passed. Worth wiring up if a self-test is wanted.

### Then: reset pings for every window, not just maxed ones

Anthony wants to be told about **Claude's 5-hour, Claude's weekly, and Codex's weekly**
resets. Two blockers, both fixed:

1. **`reset_arm` is keyed by provider alone** (`provider TEXT PRIMARY KEY`), so Claude
   could only ever track ONE window — 5-hour and weekly could not both be armed. New
   table `reset_arm_window`, keyed `(provider, window_key)`. The old table and the old
   maxed-only code path are untouched and still reachable via `resetPingMode: "maxed"`.
2. **`resetsAt` jitters sub-second on every poll** — Claude reports `21:30:00.865986`
   then `21:30:00.121346`; Codex alternates `05:24:52`/`05:24:53`. The old
   `currentSameKey.resetsAt !== armedResetsAt` string comparison reads that as a
   rollover. New path compares instants with a 5-minute tolerance
   (`RESET_ADVANCE_TOLERANCE_MS`) and only counts *forward* jumps. There is a regression
   test built from the real observed values.

New `checkEveryWindowResets` in `notify.js`, selected by `notifications.resetPingMode =
"every"` (default remains `"maxed"`, so all pre-existing tests are untouched). Scoped to
`resetPingProviders: ["claude","codex"]` — Antigravity's buckets are neither 5-hour nor
weekly. First sighting of a window arms silently, so enabling this never causes a burst.
7 new tests; suite 184 → 191, all passing. Verified live after `launchctl kickstart -k`:
`reset_arm_window` holds exactly `claude/five_hour`, `claude/seven_day`, `codex/primary`.

**Measured frequency** (from `limit_snapshots`, 15 days) — note that counting distinct
`substr(resets_at,1,16)` values *overstates* this 2× because of the jitter straddling
minute boundaries; Jul 29's "10" is really 5 windows (01:00, 06:00, 11:30, 17:20, 23:30):

- Claude 5-hour: ~5 rollovers on a working day, fewer when idle (window starts on first
  message, so no session = no rollover).
- Claude weekly: 1/week, Tuesdays ~11:00 PM Pacific.
- Codex weekly: 1/week, Tuesdays ~10:25 PM Pacific.

### Then: notifications now come from the app, not osascript

Anthony got no banner from the osascript test, and said he used to see these attributed to
**Script Editor** but wants them to read **AI Usage**. Both are the same root cause:
`osascript -e 'display notification'` is delivered by the Script Editor process, so that
is the name, the icon, and the only System Settings switch that governs it.

Notifications are now posted by the menu-bar app (`com.anthony.ai-usage-menubar`, display
name "AI Usage"):

- `collector/lib/notify-queue.js` appends to `data/notify-queue.json` (temp file + rename,
  capped at 25 entries, ids never reused).
- `menubar/.../NotificationBridge.swift` requests authorization at launch and drains the
  queue on the app's existing 30-second refresh, posting via `UNUserNotificationCenter`.
  It remembers the highest id posted in `UserDefaults`, and skips entries older than an
  hour so a spell with the app closed can't dump a pile of stale banners.
- `notifications.delivery` picks the mechanism; `"app"` is the default, `"osascript"`
  keeps the old behaviour.

**The blocker, and the thing to not lose:** the first attempt failed with
`Notifications are not allowed for this application`. The cause is that `install.sh`
copies the bundle with `ditto` and the LaunchAgent runs the executable *inside* the
bundle directly — so LaunchServices was never told the app exists, and an unregistered
bundle is refused notification permission outright. `lsregister -f "/Applications/AI
Usage.app"` fixed it immediately, and `install.sh` now does this as a required step. If
notifications ever go silent after a reinstall, check this first.

Verified end to end, not just unit-tested: rewound `reset_arm_window` for Claude's 5-hour
window a day into the past, and the running collector detected the rollover, queued the
ping, and the launchd-managed app posted it with no error in `data/launchd-app.log`.
`scripts/send-test-notification.js` sends one down the same path on demand.
`tests/notify-queue.test.js` adds 5 tests (191 → 196).

Note `~/Library/Preferences/com.apple.ncprefs.plist` is unreadable without Full Disk
Access — `plutil` on it returns nothing at all, so "the bundle id isn't in ncprefs" is not
evidence of anything. Use the app's own error log instead.

**Codex has no 5-hour window on Anthony's plan.** `rate_limits.primary` carries
`window_minutes: 10080` (7 days) and `secondary` is null in every recent rollout file;
`limit_snapshots` has only ever recorded `codex/primary` across 2,545 readings. The
collector already reads `secondary`, so if the plan ever gains one it pings with no code
change. Do not "fix" this by inventing a 5-hour Codex window.

## Eleventh session (2026-07-17): "This week by model" on the right-click card (commit `3a267b0`)

The right-click detail card now shows, below its limit bars, a per-model breakdown of
token usage for the current weekly period (aligned to that provider's weekly reset, not
the calendar):

- New `collector/lib/db.js` function `weeklyModelTotals(db, provider, sinceDay)` sums
  `input+output` from `daily_rollups`, grouped by model.
- New `collector/lib/status-writer.js` function `computeWeeklyModels` fills a new
  `providers.<name>.weeklyModels` field in `status.json`, using a ported copy of the
  dashboard's `formatModelName` for friendly names.
- **Codex** always lists Sol/Terra/Luna/Mini (0 when unused this week) plus an "Other"
  row folding in anything else (e.g. its auto-review model). **Claude** lists whichever
  models it used, biggest first. **Antigravity** stays empty — no per-request stream to
  break down by model, so its card is unchanged.
- Swift side: `StatusModel.swift`'s `Provider` gained `weeklyModels`, and
  `MenuRowViews.swift`'s `ProviderCardView` renders the new section.
- `docs/STATUS-CONTRACT.md` already documents the new field (added by the implementing
  agent, verified accurate this session — no changes needed).
- New `tests/weekly-models.test.js`. Test count 178 → **184**.

Full plain-English detail in `docs/USER-MANUAL.md` (right-click section), architecture
detail in `docs/CREATION-GUIDE.md`, and the source/cutoff-logic detail in
`docs/DATA-SOURCES.md`.

Next session: read `docs/HANDOFF.md` first, as always.

# Prior status (tenth session): rings drain, Claude tracks 5-hour, maxed countdown, reset pop-ups

## Tenth session (2026-07-17): Rings show remaining, Claude ring = 5-hour, maxed countdown, reset pop-ups (commit `bc2c32b`)

Five related changes, all continuing to sharpen the ninth session's ring-gauge redesign:

1. **Rings now drain instead of fill.** `RingGauge` is fed `remaining/100` instead of
   `used/100`, so a full ring means plenty left and an emptying ring means you're running
   out. New `MenuTheme.remainingColor` recolors by how much is **left**: green above 50%
   remaining, amber at 50% or less, red at 20% or less (previously the color thresholds
   were keyed off usage, not remaining).
2. **Claude's ring now tracks the 5-hour window specifically.** `MenuBuilder.primaryWindow`
   used to show whichever window (5-hour or weekly) was highest; for Claude it now prefers
   `five_hour` explicitly, falling back to the old logic only if that window is missing.
3. **Maxed-out countdown.** New `bindingMaxedWindow` + `compactCountdown` in
   `MenuBuilder.swift`: when a provider's binding window (the one that actually gates
   usage — Weekly if Weekly is maxed, else 5-hour) hits ~100% used, the menu bar item
   shows a compact countdown like "Claude 4d" instead of a percentage, using whichever
   reset actually matters rather than whichever resets soonest.
4. **New reset pop-up notification.** `collector/lib/notify.js` gained
   `checkResetNotifications`, wired into `main.js`'s `refreshStatus` alongside the
   existing 80%/95% threshold alerts. A new `reset_arm` SQLite table (`schema.sql`) arms
   when a provider's binding window maxes out and clears (firing one macOS notification
   via `osascript`, "‹Provider›'s ‹Window› limit has reset — you're good to go") when that
   same window is later seen no-longer-maxed. Gated by a new config key,
   `notifications.notifyOnReset` (default `true`) — a kill-switch separate from the
   existing threshold alerts. New `tests/notify.test.js` (213 lines) covers arm/clear/fire
   and the binding-window selection.
5. **Right-click now shows only the clicked provider.** `rebuildDetailMenu(_:only:)` scopes
   the detail dropdown to just the provider that was right-clicked, instead of building all
   three providers' cards into one menu. Left-click (open that provider's app) is
   unchanged.

Test count 172 → **178**. Full plain-English detail in `docs/USER-MANUAL.md` (menu-bar
section), architecture detail in `docs/CREATION-GUIDE.md`, and the reset-notification
mechanism in `docs/DATA-SOURCES.md`.

Next session: read `docs/HANDOFF.md` first, as always.

## Ninth session (2026-07-17): Menu-bar redesign

Menu-bar redesign — three ring-gauge items, click-to-open apps, right-click details. The
single combined menu bar item (`C 96% ↻1h15m · X 15% ↻7d · A 7% ↻4h5m`) is gone,
replaced by three separate items (Claude, Codex, Antigravity), each showing the
provider's name plus a small ring gauge that fills clockwise and turns green (under
70%) → amber (70–90%) → red (90%+). Left-click a name to open that provider's own app
(Claude.app, the ChatGPT desktop app for Codex, Antigravity.app); right-click (or
Control-click) for the detailed dropdown (usage bars + reset pills, then Open
Dashboard/Refresh now/Quit). Items can be reordered with ⌘-drag. Commit `8ea58e2`. Tests
remain 172/172 (Swift isn't covered by `npm test`).

## Eighth session (2026-07-17): Claude self-heals in real time, Antigravity leads with Gemini, resets are now prominent

Six changes landed this session, all backward-compatible additions to `status.json`
(now documented in `docs/STATUS-CONTRACT.md`, new this session). Test count 144 → 172.

1. **Claude auto-refresh (real-time fix).** Until now, Claude's numbers only came back
   to life when Anthony happened to run `claude` in Terminal — the desktop app never
   refreshes the Keychain login token itself, and neither did this app (by design). New
   `scripts/refresh-claude-auth.sh` runs the official `claude` CLI (`claude -p "ok"
   --model haiku` — a tiny throwaway prompt, purely to trigger the token refresh) on its
   own schedule via a new LaunchAgent, `com.anthony.ai-usage-claude-refresh`
   (`scripts/launchd/com.anthony.ai-usage-claude-refresh.plist.template`, every 4 hours
   plus once at login). `scripts/install.sh` now installs **three** LaunchAgents instead
   of two; `uninstall.sh` removes all three. New
   `collector/lib/claude-auto-refresh.js`: when the collector itself hits a Claude auth
   failure, it also kickstarts that refresh LaunchAgent immediately (capped to once per
   `cooldownMin`, default 60, so a genuinely revoked login can't cause a kickstart loop).
   New config: `providers.claude.autoRefresh {enabled, intervalHours: 4, cooldownMin: 60}`
   — a kill-switch if this behavior ever needs to be turned off. The access token lives 8
   hours; refreshing every 4 keeps Claude's numbers effectively real-time with zero
   action from Anthony. The old `hint` text in the dashboard/menu bar was softened to
   match — it now explains the refresh happens automatically, and only suggests running
   `claude` by hand if things still look stuck after several hours.
2. **Antigravity now leads with Gemini.** `bucketWindows()` in
   `collector/providers/antigravity.js` used to sort its two pools alphabetically, which
   put "Claude + GPT" first — the opposite of what Anthony actually wanted highlighted.
   It now explicitly ranks `gemini_bucket` first, then `claude_gpt_bucket`. This changes
   what the menu bar's "A %" figure shows (the Gemini pool, not whichever pool happens
   to be most-used) and reorders the Antigravity tab and the Overview card so Gemini's
   bar appears first.
3. **Antigravity decode fix (closed-IDE fallback).** The Antigravity IDE changed its
   on-disk `state.vscdb` format — the quota data is now nested two extra plain-protobuf
   envelope layers deeper than before. `findUserStatusFields()` was updated to descend
   into those plain envelopes (not just the base64-wrapped ones it already handled), so
   reading quota from a closed IDE works again.
4. **Antigravity staleness fix.** A cached vscdb snapshot from a closed IDE was being
   wrongly marked "stale" — but Antigravity's quota only changes while the IDE is
   actually running, so an old snapshot from a closed IDE is still the true current
   value (not out-of-date) until its reset time actually passes. `lastSuccessAt` now
   reflects when the collector *read* the file, and a new `meta.snapshotAt` carries the
   file's own last-modified time as an honest "as of" caption shown in the menu-bar
   tooltip. Individual windows whose reset has genuinely passed still correctly show
   "–%" (expired) — this fix only stops a fresh-but-old-mtime snapshot from being
   mislabeled.
5. **Resets are now prominent everywhere.** Dashboard bars show a small countdown chip
   next to the percentage (e.g. "Resets in 2h 15m"); the Overview rings' reset text is
   no longer muted/faint; the menu bar's cycling title now includes a compact countdown
   per provider (e.g. `C 89% ↻2h48m`); the dropdown lists each reset on its own line;
   long countdowns format as days (e.g. "in 4d 11h") instead of an unwieldy hour count.
   `status.json` gained two new additive per-window fields, `resetsFriendly` and
   `resetsCountdown` (precomputed human phrasing), which the Swift menu bar app now
   consumes directly instead of doing its own date math.
6. **Code cleanups.** Removed a duplicate `escapeAttr` helper in `dashboard/lib.js`
   (everything now uses the single `escapeHtml`); deleted the dead, unused
   `dashboard/tabs/gemini.js` file; added `docs/STATUS-CONTRACT.md` documenting the
   `status.json` contract plus `tests/status-contract.test.js`, a shape test so a future
   collector change that would break the Swift app now fails `npm test` instead of
   shipping silently.

Next session: read `docs/HANDOFF.md` first, as always.

## Seventh session, closing pass: documentation completed (commit bbff4b4)

Per Anthony's request, agents audited every .md file against the current code and wrote
the missing manuals. NEW: docs/USER-MANUAL.md, TROUBLESHOOTING.md, SETUP-GUIDE.md,
CREATION-GUIDE.md (plain English, director-spot-checked). UPDATED: HANDOFF.md rewritten
from scratch (was two sessions stale and self-contradictory — it is now the
session-start briefing), PLAN.md header marked HISTORICAL/superseded, DATA-SOURCES
freshness date, INTERFACE.md enrich guard key v1→v2, README honesty-features + credits
mentions. Bonus fix from the audit: notify.js PROVIDER_NAMES gained antigravity (alerts
would have shown the raw key). 144/144 tests. Next session: read docs/HANDOFF.md first.

## Seventh session (2026-07-16 night): three audited causes, all fixed (144/144 tests)

Anthony: "the numbers are still wrong." Three parallel audit agents traced each provider
end-to-end. Verdicts + fixes (full data detail in DATA-SOURCES.md):

1. **Codex flapped because of parallel sessions (our bug, fixed).** rate_limits is a
   global account value but each session's rollout file has it only as-of that session's
   last server call; picking one file by mtime let idle files' old values (56%) beat the
   active file's real value (89%). codex.js now scans all files modified within
   scanHorizonHours (48), picks the snapshot with the newest EMBEDDED line timestamp
   (pickNewestSnapshot), skips files with no rate_limits yet (brand-new sessions used to
   make the provider throw), caches per-file reads by mtime+size. Also: "Monthly" label
   for 43200-min windows; new payload fields (limit_id/credits/…) tolerated. VERIFIED:
   weekly stable at the true 100% (Anthony really did hit his weekly limit) across polls.
2. **Claude was frozen upstream (desktop bug, now detected honestly).** five_hour sat at
   exactly 75.0 for 28+ hours with fabricated resets_at = capturedAt+3600s (which had
   neutralized the fifth session's expired-window fix). Now: isFabricatedReset() nulls the
   fake reset; status-writer detectSuspectWindows() flags windows whose utilization hasn't
   moved for frozenAfterHours (6) while local usage kept flowing → rendered "–%" +
   excluded from menu bar/alerts; per-provider `hint` tells Anthony the healing action
   (run `claude` in Terminal once → OAuth token refreshes → real numbers return);
   statusline file now MERGES buckets with per-bucket capturedAt (a seven_day seen once
   survives five_hour-only desktop payloads). VERIFIED live: five_hour suspect+"–%",
   and a REAL weekly 42% window appeared immediately and took over the menu bar ("C 42%").
3. **Antigravity bars were CORRECT** (remainingFraction=remaining confirmed 4 ways; the
   429s came from the old daily-build process + a separate per-model quota surface). Added
   the missing meter: monthly credit pools (meta.credits → status.json credits → "Monthly
   credits" section on the tab; prompt credits 99% consumed, 500 of 50,000 left).
   Deliberately NOT windows so the monthly pool can't pin menu bar "A" or fire permanent
   alerts. Credits semantics still unverified for g1-pro tier — caution sentence stays in
   the UI until a live decrement is observed (then delete the sentence in
   provider-detail.js renderAntigravityCredits).

status.json additions (all backward-compatible): per-provider `source`, `hint`,
`credits`; per-window `suspect`. Swift app updated (suspect "–%" + hint line in dropdown)
and reinstalled. New config keys: providers.claude.frozenAfterHours,
providers.codex.scanHorizonHours. All subagents were told "do NOT commit" this time.

# Prior status (sixth session): Antigravity provider LIVE

## Sixth session (2026-07-16 evening): Anti-Gravity added as the third provider

Anthony asked for Anti-Gravity (Google's Antigravity IDE) in the dashboard + menu bar with
all models' usage and resets as visual bars, real-time. Phase 6's "Antigravity eval"
resolved: fully feasible, now SHIPPED and verified live.

- **Provider `collector/providers/antigravity.js`**: reads the IDE's own local
  language-server RPC (GetUserStatus; port+csrf discovered via ps/lsof, cached) with a
  `state.vscdb` protobuf fallback for when the IDE is closed (hand-rolled zero-dep
  protobuf walker). Full details in docs/DATA-SOURCES.md. KEY FACT verified three ways:
  `remainingFraction` = fraction REMAINING (utilization = 1 − remaining; an earlier
  research pass had guessed "used" from a miscorrelated log line — the log was the OLD
  daily-build process). NO weekly window exists in Antigravity's payload.
- **Quota buckets, not per-model meters**: all Gemini variants share one pool; Claude +
  GPT-OSS share another. Windows now carry an optional `models: []` list (INTERFACE.md
  updated; status-writer passes it through) and the dashboard renders model chips under
  each bar. No event stream exists → collectEvents empty, Antigravity tab shows an
  honest "quota bars are the authoritative measure" note instead of token sections.
- **Dashboard**: new Antigravity tab; Overview now renders whatever providers are in
  status.json (hardcoded ['claude','codex'] removed); purple provider color in
  tokens.css (both themes); Codex copy sharpened (limits are account-wide). Verified in
  browser, Light+Dark, zero console errors.
- **Menu bar**: "C · X · A" — the A segment needed zero Swift changes (labels come from
  config.menubar.providerLabels); rebuilt the app once anyway to slot antigravity into
  the dropdown ordering (StatusModel.swift priority map). Reinstalled to /Applications.
- **Config**: providers.antigravity enabled (staleAfterMin 30, poll 60s). Gemini stays
  disabled — Antigravity covers the Google side with a verified source.
- **Tests: 114/114 pass** (28 new provider tests + 3 status-writer tests). Live checks:
  /api/status ok, no csrf token anywhere in logs, and the honesty features were observed
  working in real time (the Claude/GPT bucket reset mid-verification: bar dropped
  79% → fresh window; Claude showed "–%" on an expired window).
- Watched a real reset + real usage climb live — the 30s polling loop is genuinely
  real-time for Anthony's purposes.
- NOTE (process): the Haiku test subagent committed mid-session (f08aeaa) with
  `git add -A`, sweeping in-progress dashboard edits; harmless (contents verified), but
  a brief "Codex is interfering again" scare followed until the co-author trailer proved
  it was our own subagent. code_mode_host running ≠ Codex touching this repo.
- Remaining as before: Phase 5 verification (notify.js live fire, install scripts,
  plain-English manuals) — see "What is NOT started".

# Prior status (fifth session): stale-data honesty + daemon responsiveness fixes

## Fifth session (2026-07-16 afternoon): "the data is wrong" investigation

Anthony reported the app showing "Claude 75%, resets 1:33 PM" while Claude Code desktop
showed "Current session 39%, resets in 3h19m". Root causes found and fixed:

1. **Expired windows were shown as current.** The 75% was a statusline snapshot from
   12:33 PM; nothing treated "resetsAt is already in the past" as disqualifying, so the
   old % stayed up as if live. FIX: `isExpiredWindow` in status-writer.js; expired windows
   now carry `expired: true` in status.json, are excluded from the menu bar % / attention
   flag / alerts, and render as "–% · window reset <time>, awaiting fresh data" in the
   dashboard (lib.js self-computes expiry client-side too) and the Swift dropdown.
   4 new tests; old test fixtures moved to dynamic future reset times.
2. **The desktop app's statusline payload fabricates five_hour.resets_at** — two
   snapshots both exactly capturedAt + 3600.0s (see DATA-SOURCES.md). So "resets 1:33 PM"
   was never real. Expiry handling makes this honest; nothing else to fix on our side.
3. **The desktop app runs the statusline hook only sporadically** (observed >70 min gaps
   mid-session), and the Keychain OAuth token had been expired since Jul 10 (desktop never
   refreshes it — confirmed). So during desktop-only use, Claude data lags by design;
   verified there is NO better source (transcripts carry no rate limits, desktop app state
   is internal, CLI has no usage subcommand).
4. **The daemon's HTTP server froze for seconds at a time** (curl timeouts) because ingest
   parse loops, the codex cold-start replay, and the synchronous Keychain read all block
   the shared event loop. FIX: `makeLoopYielder` (jsonl-cursor.js) yields every 500 parsed
   lines in the claude/codex line loops + codex replay; `readKeychain` is now async
   execFile. DB queries were measured fine (<4 ms each).

All 83 tests pass. Menu bar app rebuilt and reinstalled to /Applications; both launchd
services kickstarted; dashboard click-verified (all 5 tabs, zero console errors) and the
expired-rendering path exercised live in the page.

# Prior status (fourth session): Phase 4 DONE

**IMPORTANT — two AIs worked here in parallel (resolved, but read this).** On the night
of 2026-07-15/16, OpenAI's Codex (ChatGPT app, code mode) worked on this repo at the same
time as Claude, without coordination. Codex: installed the LaunchAgents + /Applications
app (Phase 5 plumbing — live and working), made commit 8ec1023 (labeled "Gemini provider"
but actually a grab-bag: gemini.js, notify.js, install scripts, advisor drafts, a
dashboard Advisor tab), and started rewriting the advisor engine the next morning.
Anthony chose to have Claude take over: all Codex advisor/engine code was audited
line-by-line (one fatal http-server.js syntax error found and fixed; subagent counts were
inflated 846 -> real 46), its half-finished morning rename of the install scripts was
REVERTED (it contradicted the LaunchAgents actually installed; copies preserved in the
session scratchpad), and the Gemini provider was kept but DISABLED in config until
verified. Rule going forward: ONE AI per project folder at a time.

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

- **Phase 4 — model advisor (DONE, director-verified 2026-07-16)**: engine in
  collector/advisor/{features,rules,classify,weekly-report,enrich}.js; session
  enrichment now populates tool_calls, files_edited (distinct paths), first_prompt
  (cleaned; scheduled tasks show as "Scheduled task: <name>"), and subagent_count =
  distinct subagent transcripts. One-time back-enrichment guard: meta key
  `enrich_reenrich_v2` (bump suffix to force re-run). /api/sessions + /api/advisor live
  (contracts documented in http-server.js); weekly report persists per Sunday-start week
  in advisor_weekly and names top time frames. Advisor tab shows real verdicts.
  Verified: 79/79 tests; back-enriched 77 sessions from 336 transcripts; 87 sessions
  classified; 10 classifications spot-reviewed (verdicts sensible — e.g. it correctly
  flags the nightly plaud-auto-pull scheduled task as not needing Opus); tab checked in
  both themes, zero console errors. Advisor rules/thresholds are a data table in
  rules.js if Anthony wants them tuned.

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

## What is NOT started / remaining (per plan phases)

- 5 (PARTIALLY done by Codex, unplanned): LaunchAgents + /Applications app are LIVE
  (com.anthony.ai-usage-collector with KeepAlive, com.anthony.ai-usage-app at login);
  install.sh/uninstall.sh committed (reviewed only lightly — re-verify before relying on
  them). REMAINING: verify notify.js actually fires (POST /api/test-notification),
  heartbeats, and the full plain-English docs set (USER-MANUAL, SETUP-GUIDE,
  CREATION-GUIDE, TROUBLESHOOTING — required by Anthony's standing instructions).
- 5 notifications (notify.js), LaunchAgents (collector + menubar login item; nvm-resolving
  wrapper — see anthony-mac-environment skill), install.sh/uninstall.sh, full docs
  (USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, TROUBLESHOOTING).
- 6 (stretch) Gemini provider, Antigravity eval.

## Currently running on this Mac (not yet installed as LaunchAgents)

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
- COROLLARY, learned the hard way 2026-07-30: the desktop app runs ~20 processes named
  exactly `claude` from `~/Library/Application Support/Claude/claude-code/<ver>/claude.app/
  Contents/MacOS/claude`. `pgrep -x claude` therefore matches all day and is USELESS as a
  "is a real CLI session running" test — refresh-claude-auth.sh skipped every cycle from
  03:45 to 18:44 because of it, the token died at 17:33, and the statusline fallback
  froze the dashboard at its 14:11 snapshot. The guard now filters on the process's
  executable path (`ps -p <pid> -o comm=`) and only defers to standalone CLI processes.
  A standalone session that is merely idle can no longer starve the token either: under
  30 min of life left, the script refreshes regardless. Single-writer `mkdir` lock, plus
  a post-refresh re-read of expiresAt so "CLI exited 0" is never mistaken for proof.
- Second half of the same failure: `claude.js collectLimits` answered an auth error from
  the statusline snapshot and returned normally, so `handleProviderError`'s kickstart
  self-heal — which only fires on a THROWN auth error — never ran while a snapshot file
  existed (i.e. never). It now logs the fallback and sets `authRecoveryNeeded`, which
  `main.js` uses to kickstart the refresh agent. Keep those two wired together.
- `claude-auth-state.json` was write-only-false: a single failed refresh left
  `authenticated:false` on disk forever (15 hours, in the real case) and the dashboard
  kept reporting an expired session long after the token was fine. Every path that
  observes a healthy token now writes `authenticated:true`.
- Regression coverage: `tests/claude-auth-recovery.test.js` sandboxes the shell script
  with stub `security`/`pgrep`/`ps`/`claude` on PATH and a fake HOME. It never touches the
  real Keychain or CLI — keep it that way.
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

## Subagent delegation map (per approved plan)

Opus: storage/advisor engines, Swift app (all done except advisor). Sonnet: providers,
daemon glue, design system, dashboard, docs. Haiku: tests, notify.js. Director (Fable)
reviews everything, runs all verifications, does all DesignSync/settings/commit actions.
