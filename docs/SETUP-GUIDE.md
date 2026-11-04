# Setup Guide — AI Usage Dashboard

Plain-English instructions for getting this running on a Mac, from scratch. Written for
Anthony or anyone helping him — no programming background assumed.

**Good news if you're reading this on Anthony's own Mac:** everything below is already
installed and running. You only need this guide if you're setting it up on a *new* Mac, or
if something needs to be reinstalled from scratch. Skip to "Verifying it works" to just
check the current setup is healthy.

---

## 1. What you need first (prerequisites)

### Node.js version 24 or newer

This app is a small program written in JavaScript that needs "Node.js" installed to run.

To check what you have, open the **Terminal** app (Applications → Utilities → Terminal)
and type:

```
node --version
```

Press Return. You need to see `v24` or higher (this Mac currently has `v24.18.0`, which is
fine). If you see nothing, or a lower version, install Node.js from
[nodejs.org](https://nodejs.org) (pick the current/latest version, not "LTS" if LTS is
older than 24) and run the check again.

The code itself needs at least Node 22.13 (the first 22.x release where the built-in
`node:sqlite` works without an extra flag; see `engines` in `package.json`). Version 24
is what this Mac runs and what the rest of this guide assumes.

### Xcode Command Line Tools

The menu bar app (the little icon in the top-right of the screen) is written in Apple's
"Swift" language and needs Apple's basic developer tools to build. Check with:

```
xcode-select -p
```

If that prints a path (like `/Library/Developer/CommandLineTools`), you're set. If it
prints an error, run:

```
xcode-select --install
```

and follow the on-screen prompts (it's a free download from Apple, no full Xcode needed).

---

## 2. Getting the code onto the Mac

The project lives in a folder at `~/Projects/ai-usage-dashboard` (that's
`/Users/anthony/Projects/ai-usage-dashboard` on this Mac). It is also backed up privately
on GitHub, under the account `lovelaceaml-hub`, in a repository called
`ai-usage-dashboard`. Nobody but Anthony (and whoever he shares it with) can see it — it
was created private and should stay that way.

**If the folder already exists on this Mac:** nothing to do here.

**If setting up on a brand-new Mac:** the code needs to be copied down ("cloned") from
GitHub. This is a one-time command run in Terminal (someone comfortable with the `gh`
GitHub tool would run something like `gh repo clone lovelaceaml-hub/ai-usage-dashboard`
inside `~/Projects/`). If you're not comfortable running that yourself, ask Claude Code to
do it for you — that's exactly the kind of one-time step Claude should run on your behalf.

---

## 3. First run — testing the collector by hand

The "collector" is the always-on program that actually gathers the usage numbers. Before
installing it as a permanent background service, it's worth running it once by hand to
make sure it works.

In Terminal:

```
cd ~/Projects/ai-usage-dashboard
node collector/main.js
```

You should see log lines print to the Terminal window, and after a few seconds you can
open a web browser to `http://127.0.0.1:8990` and see the dashboard. Press `Control-C` in
Terminal to stop it when you're done testing.

### Rebuilding historical model and performance data

After installing an update that adds model labels or turn measurements, run this
one-time maintenance command from the project folder:

```
node collector/main.js --backfill
```

It re-reads the local Claude and Codex transcripts, preserves the raw model ids, and
fills any available historical effort, first-token, duration, and output-speed fields.
The command is safe to run again: a SQLite guard makes a completed backfill a no-op.

---

## 4. Installing it as a permanent, always-on service

Rather than needing Terminal open all the time, the app installs itself as three
background services (Apple calls these "LaunchAgents") that start automatically at login
and restart themselves if they ever crash.

### What `scripts/install.sh` does

This script automates the whole install. It is meant to be safe to re-run any time (after
an update, a Node upgrade, or if something looks stuck). Reading its actual code, here is
exactly what it does, step by step:

1. Finds a working copy of `node` on the Mac (it cannot rely on Terminal's normal setup
   because background services don't get your Terminal's settings).
2. Builds the menu bar app (calls `build-menubar.sh`, described below).
3. Copies the built app to `/Applications/AI Usage.app` (or to your personal
   `~/Applications` folder if it doesn't have permission for the main one).
4. Writes three service definition files ("plists") into
   `~/Library/LaunchAgents/`:
   - `com.anthony.ai-usage-collector.plist` — runs the collector program
     (`collector/main.js`) permanently in the background, with "KeepAlive" turned on,
     meaning macOS restarts it automatically if it ever quits or crashes.
   - `com.anthony.ai-usage-app.plist` — opens the menu bar app once at login (no
     KeepAlive, so if you quit it from its own menu, it stays quit until you log in
     again).
   - `com.anthony.ai-usage-claude-refresh.plist` (added 2026-07-17) — runs
     `scripts/refresh-claude-auth.sh` every 4 hours plus once at login. This is the
     background helper that keeps Claude's login token fresh automatically, so you no
     longer need to run `claude` in Terminal yourself to keep its numbers current (see
     section 6 below).
5. Stops any old/stray copies that might already be running (so there's no conflict over
   the network port the dashboard uses).
6. Starts all three services and waits up to two minutes to confirm the dashboard answers
   at `http://127.0.0.1:8990`. The longer first-run window allows an existing local
   history database to receive a one-time performance index; later restarts normally
   answer much sooner.
7. If you have the Scriptable app's iCloud folder on this Mac (used for an optional iPhone
   widget), it copies the widget file there too. If that folder isn't found, it just says
   so — it's not an error.

**Honesty note:** `install.sh` and its companion `uninstall.sh` were originally written by
a different AI assistant that was working on this project in a separate session, and they
have only been lightly reviewed by Claude since — not rewritten from scratch. That said,
they were checked directly against this Mac's real installed service files
(`~/Library/LaunchAgents/com.anthony.ai-usage-collector.plist` and
`com.anthony.ai-usage-app.plist`), and the labels, file paths, and settings the script
would produce match exactly what's actually installed and running today. So on this
specific Mac, they're verified-correct. On a brand-new Mac, they should still work — but
because they weren't originally written by Claude, treat any error message from them as
worth double-checking rather than assuming it's your own mistake.

To run it:

```
cd ~/Projects/ai-usage-dashboard
bash scripts/install.sh
```

### The manual alternative (copying the service files by hand)

If you ever want to skip the script and do it by hand, the template files are at
`scripts/launchd/com.anthony.ai-usage-collector.plist.template`,
`scripts/launchd/com.anthony.ai-usage-app.plist.template`, and (added 2026-07-17)
`scripts/launchd/com.anthony.ai-usage-claude-refresh.plist.template`. Each has placeholders
(`__NODE__`, `__PROJECT__`, `__APP_BINARY__`) that need to be replaced with real paths,
then copied into `~/Library/LaunchAgents/` and loaded with
`launchctl bootstrap gui/$(id -u) <path-to-plist>`. This is fiddly — the script is the
easier and recommended path; this is just documented here so it's not a mystery.

### On this Mac specifically

As of today, all three services are already installed and confirmed running:

- **`com.anthony.ai-usage-collector`** — running with `KeepAlive`, using
  the newest nvm Node (resolved at launch by `/bin/sh -c`) against
  `/Users/anthony/Projects/ai-usage-dashboard/collector/main.js`. The old
  `/usr/local/bin/node` installer copy was retired on 2026-09-30.
- **`com.anthony.ai-usage-app`** — set to launch
  `/Applications/AI Usage.app/Contents/MacOS/AIUsageMenuBar` at login.
- **`com.anthony.ai-usage-claude-refresh`** (added 2026-07-17) — runs
  `scripts/refresh-claude-auth.sh` every 4 hours and at login, keeping Claude's login
  token fresh automatically.

You do not need to run `install.sh` again unless something breaks or you rebuild the app.

---

## 5. Building and installing the menu bar app on its own

If you only want to rebuild the little menu bar icon (for example after a code change),
without touching the background collector service:

```
cd ~/Projects/ai-usage-dashboard
bash scripts/build-menubar.sh
```

This compiles the Swift code in `menubar/` using Apple's Command Line Tools (no full Xcode
needed) and produces `build/AI Usage.app`. Then copy it into your Applications folder:

```
ditto "build/AI Usage.app" "/Applications/AI Usage.app"
```

(The full `install.sh` script does this copy for you automatically, plus the codesigning
and service setup — building it manually like this is mainly useful for testing a change
before a full reinstall.) Once it's in `/Applications` and the `com.anthony.ai-usage-app`
service is installed (see above), it starts automatically every time you log in.

---

## 6. Keeping Claude's login token fresh automatically

Claude's official usage numbers depend on a login token that only refreshes when the
`claude` command actually runs — and this app is never allowed to refresh it itself. As
of 2026-07-17, this is handled automatically: the `com.anthony.ai-usage-claude-refresh`
LaunchAgent (installed by `install.sh`, see section 4) runs `scripts/refresh-claude-auth.sh`
every 4 hours (and once at login). That script checks whether the token still has a
few hours of life left, and if not, quietly runs the real `claude` CLI with a one-word
throwaway prompt just to trigger its own token refresh — nothing is asked or answered,
it's purely to keep the login alive. **You don't need to do anything for this to work**;
it runs on its own. If you ever want to turn it off, set
`providers.claude.autoRefresh.enabled` to `false` in `config/config.json`.

Its log file is `data/claude-refresh.log`. Anything the script prints outside that log,
such as a crash before it starts logging, lands in `data/launchd-claude-refresh.log`
(set by the LaunchAgent). It can be restarted/tested the same way as the collector:

```
launchctl kickstart -k gui/$UID/com.anthony.ai-usage-claude-refresh
```

## 7. The Claude Code "statusline" hook

This app also has a second, older piece of help for getting Claude's usage numbers, for
moments when even the auto-refreshed token's official endpoint isn't reachable. The fix
is a small hook already set up in `~/.claude/settings.json` (Claude Code's own settings
file) that runs a script — `scripts/claude-statusline.js` — every time Claude Code
renders its status line during a session.

What it does: every time you're actively using Claude Code, this script quietly saves a
snapshot of your current usage percentages to a file
(`data/claude-ratelimits.json`) inside this project. The dashboard's Claude provider reads
that snapshot as a backup whenever the official, more-authoritative source isn't reachable
(which happens when your login token has temporarily expired — only using the `claude`
command in Terminal refreshes that token, so the dashboard can't refresh it itself).

**This hook is already configured — you don't need to do anything.** It was set up with
Anthony's approval. If it's ever accidentally removed from `~/.claude/settings.json`, the
Claude numbers in this dashboard will go stale faster (they'll only update when the
official endpoint happens to be reachable) but nothing else breaks.

---

## 8. Verifying it all works

1. **Menu bar:** look at the top-right of your screen. Within about a minute of logging
   in (or running `install.sh`), you should see letters and percentages like
   `C 42% · X 61% · A 23%` — Claude, Codex ("X"), Antigravity. If a provider isn't set up
   on your Mac (see below), its letter just won't appear.
2. **Dashboard:** open a web browser and go to `http://127.0.0.1:8990`. You should see
   tabs for Overview, Claude, Codex, Antigravity, History, and Advisor, each with real
   numbers. This only works on the Mac the collector is running on — it never leaves your
   machine (nothing is bound to the network, only to `127.0.0.1`, meaning "this computer
   only").

If neither shows up, check the log files inside the project's `data/` folder
(`launchd-collector.log` and `launchd-app.log`) for error messages.

---

## 9. What each provider needs (and what happens if it's missing)

Each of these is **optional** — the dashboard simply won't show a provider (or will show
an honest error for it) if its requirement isn't met. Nothing crashes.

- **Claude** — needs Claude Code installed and logged in at least once (so its login
  token exists in the Mac's Keychain), and ideally used occasionally in Terminal so that
  token stays fresh. Without it, the Claude section just won't have current numbers.
- **Codex (ChatGPT Plus)** — needs the Codex CLI to have been used, since its numbers
  come from local session files it writes. Without any Codex sessions, there's nothing to
  read yet.
- **Antigravity (Google AI Pro)** — needs the Antigravity IDE app installed and to have
  been opened at least once. Its numbers come from the IDE's own local status service.
- **Gemini** — intentionally turned off in this app's settings right now (not because it's
  broken — it just doesn't have a verified, working data source yet). It's mentioned here
  so you know its absence is on purpose, not a bug.

---

## 10. Uninstalling

To remove the background services and the app (but keep all your collected history and
the project folder itself):

```
cd ~/Projects/ai-usage-dashboard
bash scripts/uninstall.sh
```

This stops and removes all three LaunchAgents (`com.anthony.ai-usage-collector`,
`com.anthony.ai-usage-app`, and `com.anthony.ai-usage-claude-refresh`), quits the menu bar
app if it's running, and deletes
`AI Usage.app` from `/Applications` (or `~/Applications`). It explicitly does **not**
touch anything inside the project's `data/` folder or any Keychain secrets — your usage
history is preserved in case you reinstall later.

To also delete the project folder and its data entirely, that's a manual step (drag the
`ai-usage-dashboard` folder to the Trash) — the uninstall script deliberately doesn't do
that automatically.
