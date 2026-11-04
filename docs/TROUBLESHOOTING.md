# AI Usage Dashboard — Troubleshooting

Find what you're seeing below, and do the fix underneath it. Most problems have a
one-line fix. If you're not comfortable typing commands, ask Claude in a new session to
run the fix for you — just describe what you're seeing.

## The menu bar shows "AI –" (no letters, no percentages)

This means the background program that collects the data (called the "collector") isn't
running or hasn't reported in recently, so the menu bar has nothing to show.

**Fix:** The collector is set up to restart itself automatically (both at login and any
time it crashes), so this usually clears up on its own within a minute or two. If it
doesn't, you can force it to restart right now by opening the **Terminal** app and
running this one line:

```
launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector
```

(If you're not sure how to open Terminal: press Command+Space, type "Terminal", and
press Return. Paste the line above and press Return.)

Give it about 10–20 seconds after running that, then check the menu bar again.

## Claude's numbers are frozen and something says it can't read your sign-in

If Claude's percentage stops moving and the dashboard says it can't find your Claude Code
login, **do not sign in again — you are almost certainly still signed in.** This happened
on 2026-08-05 and took two days to understand, so it is worth checking properly.

The cause is that more than one saved item in your Mac's Keychain can share the name
`Claude Code-credentials`. Other sign-ins (the MCP connectors) sometimes add one. Your real
Claude login is stored under **your username**; the extra one is not, and it holds no
login at all. Anything that looks the item up by name alone can be handed the wrong one.

**Check which items exist.** This lists names only — it reads no passwords:

```bash
security dump-keychain | grep -B6 '"svce"<blob>="Claude Code-credentials"' | grep '"acct"'
```

If you see more than one line, that is this situation. The app already handles it (it now
looks up by username, not just by name), so the fix is to restart the collector:

```bash
launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector
```

Then confirm it found the right one — this should name your account:

```bash
grep "using Keychain entry" ~/Projects/ai-usage-dashboard/data/collector.log | tail -1
```

**Do not delete the extra Keychain item.** It belongs to one of the MCP connectors, and
deleting it would sign you out of that connector for no benefit.

**A separate self-heal (added 2026-09-07):** sometimes the login item is found but happens
to be mid refresh for a moment, holding no usable token yet. That used to look exactly like
an expired sign-in and stayed stuck until the collector was restarted by hand. Now the
collector looks again on its own every 15 minutes instead of giving up after the first try,
so the dashboard should say "waiting for Claude Code to finish refreshing its login" and
clear on its own within about 15 minutes. That neutral message is not open-ended, though: it
gives way to the normal sign-in expired alert after about an hour of the login still carrying
no token, or sooner if the refresh helper (scripts/refresh-claude-auth.sh) confirms on its own
4-hourly check that the login is actually gone. If you see the normal "sign-in expired" alert
instead of the neutral message, treat it as real and follow the /login steps above.

## Claude shows "–% looks stuck" or the number seems old

This is the tool being honest with you, not a bug. It means Claude's own official usage
number stopped updating — it reported the exact same percentage for several hours in a
row even though you were clearly still using Claude. Rather than show you a frozen
number as if it were live, the tool marks it "looks stuck" and switches to "–%".

**Why it happens:** if you mostly use the **Claude desktop app** (rather than the
Terminal), the desktop app only forwards fresh usage data to this tool sporadically —
sometimes it goes over an hour between updates, and occasionally it stops updating
altogether until something refreshes its internal login token. This is a known quirk of
how the desktop app shares data, not something wrong with this tool or your account.

**As of 2026-07-17, this now mostly fixes itself.** A background helper quietly runs
your Claude login every 4 hours (and immediately if it notices the login has expired),
so this should clear up on its own within a few minutes without you doing anything. If
you want to confirm it's working, there's a log at `data/claude-refresh.log` inside the
project folder (and `data/launchd-claude-refresh.log` if the script failed to start) — a new Claude session can check it for you.

**2026-07-30 — this helper was silently doing nothing, and now it works.** Two faults
stacked up and froze Claude's numbers at 2:11 PM for most of a day:

1. The helper stepped aside whenever it saw a program named `claude` running, so as not
   to renew the login at the same moment as something else (doing both at once logs you
   out for real). But the **Claude desktop app runs about twenty such programs of its
   own**, so with the app open — all day, every day — the helper stepped aside every
   single time and never renewed anything. It now recognises the desktop app's programs
   and ignores them, and if the login is within 30 minutes of dying with nobody else
   renewing it, it renews regardless.
2. When the login did expire, the tool quietly served the last snapshot it had instead of
   saying anything, which also meant it never asked for a renewal. It now says so in the
   log and requests a renewal within about three minutes.

Together those mean an expired login now repairs itself in minutes rather than sitting
frozen. The manual fix below still works and does no harm.

**If it's still stuck after several hours anyway** (the automatic helper is disabled, or
something's gone wrong with it), the manual fix still works: open **Terminal** and simply
run:

```
claude
```

Just typing `claude` and letting it start up (you don't need to ask it anything) is
enough — this refreshes the login token behind the scenes, and within moments the real,
current numbers (including the weekly and per-model limits) come back on their own. You
can then close that Terminal window.

**If you'd rather turn the automatic helper off entirely** (not recommended — it's what
keeps Claude's numbers live without you having to think about it), a new Claude session
can flip `providers.claude.autoRefresh.enabled` to `false` in `config/config.json` for
you.

## Codex's number seems too high or too low

Codex's limit bars show the **real, official, account-wide number** straight from
Codex — this is not a local estimate. If you have several Codex sessions open at once
(for example, more than one Terminal tab or window running Codex), the tool is smart
enough to always pick the most current one among them, so multiple open sessions no
longer cause the number to jump around or look wrong. If a number still looks off,
double-check what Codex's own interface shows you — if they disagree, something upstream
changed and it's worth mentioning that to Claude in a new session so it can dig in.

## Antigravity shows "awaiting fresh data"

This means the tool couldn't get a live reading from the Antigravity app just now — it's
either not running, or was just closed — and it's showing you the last reading it has
instead of pretending that old reading is current.

**Fix:** open the **Antigravity** app once (you don't need to do anything inside it,
just open it so it's running in the background). The tool reads its live data straight
from the app while it's open. Once it's running, the next check (within about a minute)
will pick up fresh numbers.

## I'm not getting the "limit has reset" pop-ups

**First, confirm the switches.** As of July 30, 2026 reset pings are the *only*
notifications you should ever see, on purpose: `config/config.json` has
`"enabled": true`, `"notifyOnReset": true`, `"notifyOnThreshold": false` (that last one
deliberately silences the 80%/95% warnings — those going quiet is not a bug), and
`"resetPingMode": "every"`.

**Expecting a Codex 5-hour ping? There isn't one, and that's not a fault.** Codex reports
a single *weekly* window to this tool — 15 days of stored history, every reading a 7-day
window, `secondary` always null. Nothing to ping on. Claude reports both a 5-hour and a
weekly window, and both ping.

**No 5-hour Claude pings on a quiet day is also normal** — that window only starts when
you begin a session, so if you didn't use Claude it never rolls over.

If a ping that *should* arrive isn't arriving, the cause is on the macOS side — keep
reading. You can also check what the collector is tracking right now:

```
sqlite3 -header -column ~/Projects/ai-usage-dashboard/data/usage.db "SELECT * FROM reset_arm_window;"
```

That should list `claude/five_hour`, `claude/seven_day`, and `codex/primary` with the
reset time each is currently waiting on.

When a limit window rolls over, this tool is supposed to tell you so — "Claude's 5-hour
limit has reset". If you never see these, here's what to check.

**Where it comes from (changed again July 31, 2026).** It is now a **dialog in the middle
of the screen that stays until you click OK**, shown by **Heads Up**
(`~/Projects/heads-up`), not a banner. `notifications.delivery` in `config/config.json` is
`"popup"`. Three modes exist, each falling back to the next if it fails:

| `delivery` | What you get |
|---|---|
| `"popup"` | A Heads Up dialog. Needs no notification permission at all — it's a window. |
| `"app"` | A banner from the AI Usage menu-bar app. Fades on its own. |
| `"osascript"` | A banner macOS labels **Script Editor**. Legacy; avoid. |

**Popup troubleshooting, in order:**

1. Was it queued? `ls ~/Automation/alerts/pending/` — a file there means the collector did
   its part and the app didn't launch. Reinstall: `bash ~/Projects/heads-up/scripts/install.sh`.
2. Was it already shown? `tail ~/Automation/alerts/history.jsonl`. `"outcome":"expired"`
   means it waited over 6 hours (usually the Mac was asleep) and was retired unseen.
3. Did the collector try? `grep popup data/collector.log`. "popup failed" means it fell
   back to a banner and the reason is on that line.
4. Nothing anywhere? The rollover itself didn't fire — see `reset_arm_window` above.

**If the dialogs are simply too frequent** (Claude's 5-hour window rolls over ~5 times on a
working day), that's a one-line change, not a bug: set `"delivery": "app"` and
`launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector`.

**A dialog *and* a banner for the same event** was a real bug, fixed July 31, 2026: `open -a`
blocks until the app finishes launching, and Heads Up shows its dialog on launch, so the
collector's 5-second timeout fired and it sent a banner too. If it ever comes back, check
that `bin/headsup` still launches with a detached `Popen` and does not wait.

---

The rest of this section is about **banner** delivery (`"app"` mode), which is still the
fallback path.

**Where the banner comes from (changed July 30, 2026).** It is posted by the **AI Usage**
menu-bar app itself, so that's the name and icon on the banner, and that's the entry to
look for in **System Settings › Notifications**. It used to be sent with `osascript`,
which made macOS label the banner **Script Editor** — if you remember seeing that name,
this is why. Nothing routes through Script Editor any more.

**Fix #1 — check the app is allowed:** System Settings › Notifications › **AI Usage** →
Allow Notifications on, style Banners or Alerts.

**Fix #2 — if "AI Usage" isn't in that list at all**, macOS doesn't know the app exists.
`install.sh` copies the bundle with `ditto` and the LaunchAgent starts the executable
inside it directly, so nothing ever tells LaunchServices about it — and an unregistered
bundle is *refused* notification permission outright (the app log shows "Notifications
are not allowed for this application"). Register it and restart the app:

```bash
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "/Applications/AI Usage.app" && launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-app
```

`install.sh` now does this automatically, so this is only needed on an installation made
before July 30, 2026.

**Quick test — send yourself a real ping** through the actual delivery path:

```bash
node ~/Projects/ai-usage-dashboard/scripts/send-test-notification.js
```

A banner titled **AI Usage** should appear within 30 seconds (the app checks the queue on
its normal refresh). If it doesn't, look at `data/launchd-app.log` — the app writes any
notification error there.

**Also check the on/off switches:** each kind of pop-up has its own kill-switch in
`config/config.json` — `notifyOnReset` for this one, `notifyOnThreshold` for the 80%/95%
warnings, and `enabled` as the master. If any of them is `false`, that pop-up is
intentionally turned off. `delivery` chooses the mechanism: `"app"` (the default, shows
as AI Usage) or `"osascript"` (shows as Script Editor). A new Claude session can check the
file and flip any of them for you.

Note that `POST /api/test-notification` is **not wired up** — it answers
`{"error":"not built yet"}`. Use the command above to test delivery instead.

**One more thing to know:** this pop-up only fires when a limit that was actually maxed
out (100% used) resets — it won't fire for an ordinary reset of a window that still had
room left, and it only fires once per reset (not repeatedly), so if you've recently seen
one for a given provider, you won't see another until that provider maxes out again.

## The dashboard won't open in my browser

If clicking "Open Dashboard" (or visiting `http://127.0.0.1:8990` directly) doesn't load
anything, the collector program probably isn't running.

**Fix:** same as the first item above — open **Terminal** and run:

```
launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector
```

Wait about 10–20 seconds, then try opening the dashboard again.

## The dashboard hangs for minutes, and restarting the collector doesn't help

If `http://127.0.0.1:8990` spins for a long time (or the menu bar numbers freeze) and the
restart command above doesn't fix it, the whole Mac may be out of memory rather than the
collector being broken. Seen on 2026-09-22: the ChatGPT app's built-in Codex had left
about 380 old helper programs running after 25 hours (a fresh set of connectors, such as
Plaud, Stitch, Blender and computer use, for every Codex conversation, never closed).
Swap was almost full, and even a freshly restarted collector could not finish starting.

**Check:** open **Terminal** and run:

```
ps -axo ppid,comm | grep -cE "node_repl|SkyComputerUseClient|mcp-for-blender"
```

A normal count is under 10. Hundreds means the leftover helpers are the problem.

**Fix:** quit the ChatGPT app with ⌘Q and reopen it. That closes every helper it started.
Let any Codex conversation that is still working finish first, because quitting interrupts
it. Doing this about once a day keeps the pile-up from coming back. If the Mac is still
very slow afterwards, restart the Mac.

## The menu bar icon is missing entirely

If you don't see "AI Usage" anywhere in your menu bar (not even "AI –"), the app itself
isn't running.

**Fix:** open Finder, go to **Applications**, and double-click **AI Usage.app**. It's
set up to also start automatically every time you log in, so this should only be
necessary if it was quit manually or after a Mac restart where something went wrong.

## Numbers look frozen or wrong everywhere, across every service

**Fix:** run the same restart command as above:

```
launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector
```

Then open the dashboard and look at the small "Updated Xs ago" text at the bottom of any
service's card. If it says something like "Updated 12s ago," the collector is alive and
working — whatever looked wrong was likely just a stale number that has now refreshed.
If that line instead shows a large, growing number of minutes or hours, the collector
still isn't reporting — try the restart command again, and if it still doesn't clear up,
say so to Claude in a new session.

## Where to look deeper

There's a log file at `data/collector.log` inside the project folder that records
everything the collector has been doing, including any errors. You don't need to open or
read this yourself — if something still isn't working after trying the fixes above, just
open a new Claude session and ask it to check `data/collector.log` for you. It can read
the log, explain what's going wrong in plain language, and fix it.
