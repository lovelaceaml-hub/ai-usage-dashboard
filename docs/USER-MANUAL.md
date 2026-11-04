# AI Usage Dashboard — User Manual

A plain-English guide to the menu bar widget and dashboard that tracks how much of
your Claude, Codex, and Antigravity usage you've used up.

## What this is

This is a little helper that lives quietly in your Mac's menu bar (the row of icons at
the top-right of your screen) and keeps an eye on three things for you: your Claude
subscription (Max plan), your Codex subscription (ChatGPT Plus), and your Antigravity
usage (Google AI Pro). Each of these has usage limits — for example, Claude limits how
much you can use in a rolling 5-hour window and in a week. This tool checks those limits
regularly and shows you, at a glance, how close you are to hitting them, so you're never
caught off guard mid-task.

Everything it shows comes either straight from the official numbers each company
provides (the most trustworthy source), or from counting up your own usage on this Mac
when an official number isn't available. It's honest about which is which, and it never
guesses or makes up a number — if it doesn't know, it says so plainly (you'll see a "–"
instead of a fake percentage). All of the data stays on your own Mac; nothing is sent
anywhere else.

## The menu bar at a glance

Instead of one combined item, you'll see **three separate items** at the top-right of
your screen — one each for Claude, Codex, and Antigravity. Each one shows the provider's
name next to a small circular **ring gauge**. As of 2026-07-17, the ring shows how much
you have **left**, not how much you've used: it starts **full** and drains as you use up
your allowance for that window. A full ring means plenty of room left; an empty-looking
ring means you're nearly out. For Antigravity, the ring specifically tracks the Gemini
pool, matching the rest of the app. For Claude, the ring now specifically tracks the
**5-hour window** (previously it showed whichever window — 5-hour or weekly — happened to
be highest; now it's always the 5-hour one).

- **The ring's color tells you how urgent things are, based on how much is left:** green
  means more than half your allowance remains, amber means you're down to 50% or less,
  and red means you're down to 20% or less and close to running out.
- Antigravity's ring uses the Gemini quota pool (not whichever pool happens to be
  busiest), matching how the Antigravity tab and Overview card show it.

**When a limit is completely maxed out** (used up, effectively 100%), the menu bar item
switches to a compact countdown showing how long until it resets instead of a percentage
— for example "Claude 4d" means Claude is maxed out and comes back in 4 days. This
countdown always uses whichever reset actually matters (the "binding" one): if your
Weekly limit is the one that's used up, it shows the weekly reset even though the 5-hour
window resets sooner and wouldn't actually free you up; if only the 5-hour window is
maxed (Weekly still has room), it shows the 5-hour reset instead.

**Reset pop-ups are currently off.** Your Claude, Codex, and Antigravity figures continue
to update normally; the dashboard simply will not interrupt you with a "limit has reset"
dialog. The safeguard remains in place so a future re-enable still ignores an unused
model allowance whose provider reports a moving "resets in N days" estimate.

**Left-click a provider's name to jump straight to its app:**

- **Claude** opens the Claude desktop app.
- **Codex** opens the ChatGPT desktop app — that's where Codex lives.
- **Antigravity** opens the Antigravity app.

**Right-click (or Control-click) a provider's name** to see that one provider's details
(only that provider — right-clicking Claude shows only Claude's card, not Codex's or
Antigravity's too): every limit window for that service, shown as colored usage bars
with a reset-countdown pill under each (for example, "Resets in 2h 48m"), plus three
buttons at the bottom — **Open Dashboard** (⌘D) opens the full dashboard in your browser,
**Refresh now** forces an immediate check, and **Quit AI Usage** (⌘Q) closes the whole
tool (all three menu bar items disappear together, since they're one app under the hood).

**New: "This week by model."** Below the limit bars, the same right-click card now shows
a small list of each model that provider used this week, with a small usage bar and a
token count next to each one. "This week" always lines up with that provider's weekly
reset — the count starts over the moment the weekly limit resets, not on a fixed calendar
day. These are token counts measured locally on this Mac (how much text was read and
written), not official percentages — they're for seeing which model is eating your week,
not for judging exactly how much room is left (the bars above stay the trustworthy answer
to that).

- **Codex** always lists these ten rows independently, even when a model was unused
  this week: the current **GPT-6 Luna**, **GPT-6.1 Sol** and **GPT-6 Astra**, then the
  older **GPT-5.6 Sol**, **GPT-5.6 Terra**, **GPT-5.6 Luna**, **GPT-5.5**,
  **GPT-5.4 Mini**, **GPT-5.3 Codex Spark**, and **Internal auto review**. Each row keeps
  its own raw model id internally; unknown future ids also get their own row instead of
  being folded into **"Other"**.
- **Claude** lists whichever models it actually used this week, biggest usage first.
- **Antigravity has no such list.** Its card is unchanged — Antigravity doesn't hand over
  usage figures per individual request, so there's nothing to break down by model here,
  same as the "by model" note on its dashboard tab.

**Want them in a different order?** Hold the ⌘ (Command) key and drag one of the three
items left or right in your menu bar, just like rearranging any other menu bar icon on
a Mac.

## The desktop sheep

Three little winged sheep float above everything on your screen: one for Claude, one for
Codex, one for Antigravity. They follow you to every desktop and stay visible over
full-screen apps, so the numbers are always there without you opening anything.

**Reading them at a glance.** Under each sheep is a pill that always shows the
percentage of that provider's main limit you have used, with a bar that fills as it goes:
green while you have room, orange past 70%, red past 90%. The sheep itself carries the
same news without any reading at all:

| The sheep is | It means |
| --- | --- |
| Flying high, wings beating, wide awake | More than half your headroom is left |
| Airborne but calmer | You are past the halfway mark |
| Flying low and slow, eyes half shut | 20% or less is left |
| Landed, wings folded, asleep with "z"s | That limit is used up |
| Faded, with a question mark | No usable number right now, so it is not pretending |

Each sheep wears a collar in its provider's colour with its initial on the tag: C for
Claude, X for Codex, A for Antigravity, matching the rings in your menu bar.

**They talk.** A speech bubble pops up when something actually changes:

- A provider crosses 70%, 90%, or runs out entirely.
- A window resets and your headroom comes back.
- A number stops being readable, so you know the sheep has gone blind rather than quiet.
- Anything the collector would have sent you as a notification banner, said out loud in
  a bubble too.
- Every 15 minutes, a short check-in from whichever provider is tightest.

Only one sheep talks at a time and each bubble fades after about 9 seconds, so it never
turns into a wall of text.

**What you can do with them.**

| Action | What happens |
| --- | --- |
| Hover a sheep | Its full status appears in a bubble: window, percent used, percent left, reset time |
| Click a sheep | Same status, pinned for 10 seconds so you can read it after moving the mouse |
| Double-click a sheep | Opens that provider's app |
| Drag anywhere on the flock | Moves them; the spot is remembered next time |
| Right-click | Open Dashboard, Hide Sheep, Move to Bottom Right, or Quit |

**Turning them off and on.** Right-click any menu bar ring, then "Hide Desktop Sheep" or
"Show Desktop Sheep". The choice sticks across restarts. They start out visible.

**Where they live.** Bottom-right of your main screen by default, just above the Dock.
If you drag them somewhere and later disconnect that display, they come back to the
bottom right rather than getting stranded off-screen.

## The dashboard, tab by tab

Clicking "Open Dashboard" opens a page in your browser at `http://127.0.0.1:8990` (this
address only works on this Mac — it's not a public website). Across the top are seven
tabs:

### Overview

One card per service (Claude, Codex, Antigravity), each with a ring-shaped gauge for
every limit window it has, and a clearly visible reset time under each ring (this used to
be faint/muted text — it's now given the same visual weight as the percentage, since when
something resets is often just as useful to know as how full it is). This is the
"everything at a glance" view — good for a quick morning check. If anything is close to a
limit, a banner appears at the top explaining which service and window, and how urgent it
is.

### Claude

Bars showing every Claude limit window — the rolling 5-hour window, the weekly window,
and (when the data is available) separate weekly windows per model, since Fable and Opus
count differently against your weekly allowance than Sonnet or Haiku. These bars are the
**official numbers** — the same ones Claude itself uses to decide when you're capped.
Internal provider codenames are hidden; only account-wide limits and recognized friendly
model limits such as Weekly Fable appear.

Below that are two breakdowns that are **not official numbers, just locally counted**:
how many tokens (units of text Claude reads and writes) you've used today by model, and
the same for the last 30 days, plus a table of which projects you've been using Claude
in. These are useful for spotting patterns but should never be read as "how much is
left" — the bars above are the only trustworthy answer to that question.

### Codex

Same idea as the Claude tab: official limit bars at the top (Codex reports these as
account-wide — every model you use through Codex draws from the same pool, there's no
separate bar per model), and locally-counted token breakdowns by model and by project
below. The **Effort and speed** table keeps every catalog row visible and reports the
reasoning effort used, provider speed mode or measured output speed, average time to
first token, and average turn duration when available. These are local measurements,
not provider performance guarantees. Claude gets the same table; Antigravity has no
per-request stream to measure.

### Antigravity

Two quota bars, **Gemini shown first**: one for the pool of Gemini models, and one for
the pool shared by Claude and GPT-based models inside Antigravity (Google groups models
into these two "buckets" rather than giving each model its own limit). Under each bar
you'll see small chips listing exactly which models draw from that pool. The menu bar's
"A" percentage also reflects the Gemini pool specifically, rather than whichever pool
happens to be busier at the moment.
Antigravity does not publish weekly quota windows, so the dashboard shows only these two
source-backed 5-hour pools and never estimates a weekly percentage or reset.

Each bar now also shows its own reset countdown chip, same as Claude and Codex. Because
Antigravity's usage only changes while the Antigravity app is actually open, a bar can
sometimes show "as of &lt;a little while ago&gt;" — that's the last reading from while
the app was running, and it's still accurate; it just hasn't changed since, because
nothing has used it since.

Below the bars is a **Monthly credits** section, showing separate credit pools (for
prompts and, if applicable, for "flow" actions) that reset with your billing month rather
than every few hours. These are a different kind of limit from the quota bars above and
are shown separately so they can't be confused with them.

Unlike Claude and Codex, Antigravity doesn't report individual per-request usage, so
there's no "today by model" or "by project" breakdown here — the quota bars are the only
measure available, and the tab says so plainly instead of showing an empty table.

### History

Two charts: one tracking your official limit percentages over the last 7 days, and one
tracking your locally-counted daily token usage over the last 90 days (weighted so that
heavier models like Opus count for more, matching how they actually draw down your
limits). Below that is a **peak-hours heatmap** — a grid showing which days and hours of
the week you tend to use the most tokens, so you can see your own habits (this is about
your patterns, not any time-of-day penalty from the providers — none of them currently
charge more for using them at certain hours).

### Advisor

This tab looks back at your recent Claude and Codex sessions and says, in plain
language, whether a session could have used **lower effort or a better-suited tool**.
Since 2026-10-02 it follows your "Opus 5.5 only" rule: it never suggests a smaller
Claude model. For a Claude session it can suggest only two things: running Opus 5.5 at a
lower effort when the work was light, or handing simple mechanical or searching work to
the tool the routing table names for it (Gemini 3.8 Flash). Building work run from
Claude stays on Opus 5.5, and it never suggests moving writing people will read
(transcripts, recaps, church writing) off Claude. Codex advice uses the GPT-6 models
(Luna, Sol, Astra). The History tab uses the same verdicts ("Lower Effort",
"Better-Suited Tool"). Everything is worked out from your own local session history;
nothing is sent anywhere.

### Results

Results answers "how well does each model actually do its jobs, and what does it cost
me?" Pick 7, 30 or 90 days at the top, and optionally one project.

**Helper jobs** are the helper runs recorded in the usage log
(`/Users/anthony/Projects/docs/orchestrator-ledger.csv`), grouped by kind of job
(Building, Reviewing, Exploring, Writing docs, Other), then by model and effort:

- **Jobs:** how many runs. A retried job counts once per attempt.
- **First try:** the share of jobs that passed on their first attempt. For
  **Reviewing** this column is **Problems found** instead, because a reviewer that
  rejects work is doing its job, not failing.
- **Typical time:** the middle run time (half the runs were quicker, half slower).
- **Cost per finished job:** your monthly plan price shared out by how much of that
  month's usage each job took, then divided by finished jobs.
- **Weekly limit per job:** about how much of one week's limit a job uses.
- The row marked **all efforts** adds up every effort level for that model.

**Everyday chats** are your normal Claude and Codex sessions, per model: how many
sessions, typical length, cost, and about how much of a week's limit they use on
average. Helper runs are taken out of this section so nothing is counted twice. The
project filter only applies to helper jobs. Antigravity does not report per-chat
usage, so it has no chat row.

**Your plan prices** (Claude $200, ChatGPT Pro $100, Google AI Pro $19.99 by default)
can be edited on the tab; press Save and the dollar figures update. Every month is
priced at today's prices. The current month's price is counted only for the share of
the month that has passed, so a few days of use never absorb the whole month.

Honesty marks on this tab:

- **about**: an estimate (the weekly limit share is always an estimate).
- **not recorded**: the log has no number for this. Older runs often lack effort or
  tokens, and the weekly share is not shown while your weekly limit is under 10% used,
  because the estimate is too shaky then.
- **not enough data yet (n)**: fewer than 5 jobs, so no rate is shown. Numbers are never
  borrowed from an older version of a model.
- **at most**: an upper bound. Gemini costs are always upper bounds, and so are many
  Claude helper runs: those that could not be matched exactly to the dashboard's own
  records (older runs especially).
- **under $0.01**: a real cost smaller than one cent.

The numbers refresh at most every 10 minutes (saving new prices refreshes them at
once). The first 90-day view after a refresh can take about a second to appear.

## Understanding the honesty marks

This tool is built to never show you a number it isn't confident about. A few specific
signals to know:

- **"–%" (a dash instead of a percentage).** This shows up in three situations, and it
  always means "we don't have a trustworthy live number right now" — never a lie
  dressed up as data:
  1. The limit window has already reset (its expiration time has passed) and a fresh
     reading hasn't arrived yet.
  2. The number "looks stuck" (see next point).
  3. No reading has come in yet at all.
- **"Looks stuck."** Sometimes the official number gets frozen — it reports the exact
  same percentage for hours on end even though you're clearly still using the service.
  The tool watches for this (an unmoving percentage for several hours while your own
  usage keeps climbing) and, rather than trust a number that's obviously gone stale, it
  switches that window to "–%" and tells you it looks stuck.
- **"Action needed" banner.** When something needs your attention to fix, a banner
  appears with the exact one-thing-to-do fix — most often, "run `claude` once in
  Terminal" (see the Troubleshooting guide for exactly how to do that and why it works).
- **"As of &lt;time&gt;."** When a service's data is old rather than live, you'll see a
  timestamp telling you exactly how current the number is, instead of the tool
  pretending it's up-to-the-second.

One more honesty note specific to Claude: if you mostly use the Claude **desktop app**
rather than the Terminal, Claude's own usage reporting can lag behind — sometimes by an
hour or more — because of how the desktop app shares its data. This is a known quirk on
Claude's end, not a bug in this tool. **You shouldn't need to do anything about it
anymore** — this tool now quietly runs a small background refresh every 4 hours that
keeps your Claude login current on its own, so the numbers should stay live without you
ever running `claude` yourself. If Claude still looks stuck for several hours despite
that, running `claude` once in Terminal remains the manual fix (details in
Troubleshooting).

## Notifications

**As of July 30, 2026 you get exactly one kind of pop-up: "limit has reset."** The
80%/95% "you're getting close" warnings are turned off — the dashboard and menu bar still
show those numbers, they just don't interrupt you.

You'll get a ping every time one of these rolls over, whether or not you'd used it up:

| Ping | How often, based on your last 15 days |
| --- | --- |
| Claude's 5-hour limit reset | About 5 a day on a working day, fewer on a quiet one |
| Claude's weekly limit reset | Once a week (Tuesdays, ~11:00 PM Pacific) |
| Codex's weekly limit reset | Once a week (Tuesdays, ~10:25 PM Pacific) |

**There is no Codex 5-hour ping, because your Codex plan doesn't have a 5-hour limit.**
Codex reports a single weekly window to this tool and always has — 15 days of history,
every reading a 7-day window. If your plan ever gains a 5-hour limit, it will start
pinging on its own with no code change.

Claude's 5-hour window only starts counting when you begin a session, so on days you
don't use Claude you won't get 5-hour pings at all.

**The banner says "AI Usage" now.** It's posted by the menu-bar app itself, so that's the
name and icon you'll see, and that's the entry under **System Settings › Notifications**
where you can change its style or turn it off. It used to come through `osascript`, which
made macOS label it **Script Editor** — that's gone.

To send yourself a test banner at any time:

```bash
node ~/Projects/ai-usage-dashboard/scripts/send-test-notification.js
```

The switches under `"notifications"` in `config/config.json` — a new Claude session can
flip any of them for you:

- `"enabled": true` — the master switch. Set to `false` to silence everything at once.
- `"notifyOnThreshold": false` — the 80%/95% warnings. **Currently off.**
- `"notifyOnReset": true` — the "you're good to go" pings. **Currently on.**
- `"resetPingMode": "every"` — ping on every rollover. Change to `"maxed"` to only get
  pinged when a limit you'd actually run out of frees up.
- `"resetPingProviders": ["claude", "codex"]` — which services ping. Antigravity is left
  out on purpose; its limits aren't 5-hour or weekly.
- `"delivery": "app"` — banners come from the AI Usage app. `"osascript"` is the old way
  and shows up as Script Editor; there's no reason to go back to it.

The rest of this section describes how the warnings behave if you ever switch them on.

The tool can send you a normal Mac notification (the little banner that pops up in the
corner of your screen) when a limit crosses 80% (a heads-up) or 95% (urgent — you're
nearly out of room). Each notification only fires once per limit window, so you won't be
spammed repeatedly for the same climbing number — it waits until that window resets
before it can fire again for the same limit.

**New: a "you're good to go" pop-up when a maxed-out limit resets**, described above in
the menu bar section. It's controlled separately from the 80%/95% warnings, via
`"notifications": { "notifyOnReset": true }` in `config/config.json` — set it to `false`
if you'd rather not get that particular pop-up (a new Claude session can flip this for
you; see the Troubleshooting guide if the pop-ups aren't showing up at all).

## What updates when

- The dashboard and menu bar both refresh themselves automatically about **every 30
  seconds** — you never need to manually reload anything.
- Behind the scenes, each service is checked at its own pace so as not to hammer any of
  them with requests:
  - **Claude**: checked about every 3 minutes.
  - **Codex**: checked about every 1 minute.
  - **Antigravity**: checked about every 1 minute.
  - Your local Claude/Codex session files (for the token breakdowns) are re-scanned
    about every 2 minutes.
- So in the worst case a number might be a few minutes behind the absolute instant it
  changed — but the screen you're looking at refreshes every 30 seconds regardless, so
  you'll see the update as soon as it's available.

## Lane Planner

The Lane Planner is a page on this same dashboard for laying out a parallel work plan
without hand-typing it. You open it, drag model cards onto role slots, and it writes the
finished plan file (and the folder structure that goes with it) for you.

**Where to find it:** on the Mac, http://127.0.0.1:8990/lane-planner. On your phone,
through the same Tailscale address you already use for the rest of the dashboard:
https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/lane-planner.

**Plan title and plan id:** the page has a Plan title field and a Plan id field. The plan
id defaults to today's date plus a slug of the title, and you can still edit it by hand if
you want something different. Loading an existing plan onto the board fills in its real
plan id for you, checked in this order: first, a line in the file that states it outright
("Plan id: <id>" or "Record tree: .../runs/<id>"); if the file has neither, the
`docs/runs/<id>/` run tree the file's text cites the most times anywhere in it (every
lane's own "Read first" line and its Kickoff section usually point at the same tree over
and over, so whichever id shows up most wins); and only when the file names no id either
way does the page fall back to a guess from the file's own name. This matters
because a plan file is not always named after its own record tree: `PLAN-lane-planner-
wave2.md`'s file name suggests plan id `lane-planner-wave2`, but that plan's real record
tree is `2026-09-06-lane-planner-wave2`, since the run tree is stamped with the date the
plan was written. Writing to the wrong, filename-guessed id would point the Write dialog
at a record tree that does not exist and create a second, empty one alongside the real one.

**The six steps:**

1. **Pick New plan or Update lanes.** New plan starts a fresh plan file from a template.
   Update lanes opens an existing plan file and edits only the lanes you change, leaving
   the rest of that file exactly as it was.
2. **Set the counts.** Use the plus and minus buttons next to each role (writer, critic,
   researcher) to create empty slots. The count next to a role is simply how many slots of
   that role exist. Reviewer slots are not counted here: every writer lane always carries
   one reviewer slot, and the integration lane always carries one completion reviewer slot.
3. **Fill each slot with a model.** Drag a model card onto a slot, or, if dragging is
   awkward (this works well on the phone too), tap the slot and then tap a card. Every
   writer slot gets a reviewer slot alongside it (Opus 5.5 · high by default), and the
   integration lane, which is always present and always runs last, gets a completion
   reviewer (Opus 5.5 · high by default).

   Since 2026-10-02 the tray holds only today's models, matching the routing table:
   Opus 5.5 (Claude), GPT-6 Luna, GPT-6.1 Sol and GPT-6 Astra (Codex), and Gemini 3.8 Flash
   (Antigravity). Each card also shows a small **track record** for the kind of job its
   slot does (writers: building; reviewers and critics: reviewing; researchers:
   exploring), taken from the Results tab's last 30 days: first try (or problems found),
   typical time and cost per finished job. With fewer than 5 jobs at the slot's effort it
   uses the model's "all efforts" record; with fewer than 5 jobs overall it says "Not
   enough data yet (n)". If the Results numbers cannot be read, no badge is shown.
4. **Pick an effort for each filled slot.** Choose from low, medium, high, xhigh, or max.
   Antigravity models only offer low, medium, or high.
5. **Read any warnings.** A red badge on a slot means the page noticed something worth a
   second look, but it never stops you from keeping your choice (see "What each warning
   means" below).
6. **Write it.** The page shows you a preview of the exact file it is about to write. Once
   you approve it, it saves the plan file and also builds the plan's record-tree folders
   for you. This record-tree step runs every time you save, not just the first time: it
   never overwrites a file that is already there, and on a later save it only adds files
   for any lanes that are new since the last save. If something about the plan's index
   file needs a person to look at it by hand, you will see a warning printed alongside the
   save, not a silent skip. Every save also writes one work order for each lane into that
   plan's `orders/` folder, named `orders/<lane id>.md` (for example `orders/L3.md`), and
   keeps refreshing that file on every later save until you delete its top marker line to
   protect a hand edit, at which point it is left alone for good, so each lane's kickoff
   chat opens with a ready made instructions file instead of the plan being copied out by
   hand.

**Work order refresh rule:** every work order the page writes starts with one marker line
at the very top of the file. On a later save, the page only refreshes an order while that
marker line is still its first line. The coordinator's own compile-lane-orders script
follows the same rule. If you edit an order by hand and delete that marker line, the file
is protected for good: from then on, neither the page nor that script touches it again.
When you write a plan, the write dialog lists these protected files under "Orders left
untouched." That label means the marker line is no longer each file's first line because
you hand-edited it, not that the page removed the marker for you.

If the plan file saved but another file it writes alongside (a lane file, a work order or
the overrides note) could not be saved, the write dialog says so in its status line and
lists each one under "Files that could not be saved," with the reason code.

**Import an existing plan:** in the Write plan dialog, switch to Update lanes. Pick a
Target docs folder, then pick a plan file from the Existing plan list. Press "Load this
plan into the board" to bring that file's lanes onto the board. If the board already has
anything on it, the page asks you to confirm before it replaces what is there. Loading
brings in the plan's title, and, for each lane, its title, model, effort, fallback model
and effort, and Agents note. Writer lanes also bring in their owned paths and reviewer.
The integration lane brings in its completion reviewer, hygiene setting, and coordinator
model. A lane whose model the page does not recognize keeps its title, but no model gets
assigned to it: that empty slot shows a note that the model was not recognized and asks
you to drop a new card on it. When an import leaves any lane like this, the write dialog
lists it as a warning, and you must check the overwrite box before you can confirm the
write, the same as when you are about to overwrite a file that already exists.

Every other line the plan file already wrote for a lane, such as its Worktree, Review
tier, Depends on, Reviewers, and Hygiene lines, its per-runtime routing rows, and its
Setup line's own wording, comes along for the ride too and is written back exactly as
it was for any lane you leave untouched: previewing or writing an imported plan with
nothing changed produces no differences at all in that plan's Lanes section. Editing a
slot's model or effort changes only that lane's Setup line and its own runtime row; the
rest of that lane's setup block, and every other lane, is unaffected. A writer slot's
reviewer only ever stands for that lane's independent reviewer: editing its model or
effort updates only the independent half of that lane's Reviewers line and never
touches the controller half, and when the imported line already read
"independent=none," an edit to that slot changes nothing in the written Reviewers
line at all, since the plan never agreed to an independent reviewer for that lane
and the page never invents one on your behalf. The integration lane's own Reviewer
control stands for that lane's completion reviewer, and it edits whichever half of
that lane's Reviewers line actually names the completion reviewer, leaving the
other half exactly as imported. Most of the time that is the controller half (its
wording names the completion reviewer directly), so editing the model or effort
updates the controller half and leaves the independent half, a separately agreed
reviewer, untouched. But when the plan instead named the completion reviewer in
the independent half, such as a freshly generated plan or a line reading
"controller=none; independent=<reviewer>," the same edit updates the independent
half instead and leaves the controller half's own wording untouched.

**Fallback and Agents fields:** each filled slot also carries a Fallback model and effort
picker and a free-text Agents field. Fallback is the model that takes over writing that
lane if the chosen model's own usage pool turns out to be full when the work actually
starts, so the lane still has somewhere to go. Agents is just a plain note, whatever you
want to say about who or what should work that lane, and it is carried onto the plan's own
Agents line. Both fields are optional: leaving one empty is not the same as clearing it. In
Update lanes mode, an empty Fallback or Agents field never erases a fallback or Agents line
you already wrote by hand into the existing plan file, it only fills one in when you type
something into it. The built in "Last run shape" preset itself leaves every writer slot it
creates empty, with no model and so no fallback yet. The fallback only appears once you drop
a model onto one of those slots: for a Codex or Gemini writer the page then fills in
Gemini 3.8 Flash (High) automatically, the routing table's fallback. An Opus 5.5 writer gets
no fallback, because an Opus 5.5 lane waits for its limit to reset rather than moving to
another model.

**Lane countdown:** each model card in the tray carries a live countdown next to its pool
percentage. Most of the time this text comes straight from the server and reads something
like "Mon 3:18 PM (in 22h 44m)," a friendly reset time followed by a countdown in
parentheses. If the server sends only one of those two pieces, the page shows just that
piece on its own, with no parentheses. Only when the server sends neither does the page
fall back to computing its own plain countdown from the reset time, reading something like
"resets in 2h 15m," or, for a wait of more than a day, "resets in 1d 03h." This matters most
once a pool shows 100 percent, since that is when you actually need to know when it opens
back up. The countdown ticks every 60 seconds, the same cadence the page uses to check pool
status from the server, so it never runs on its own separate timer. "Pool unknown" is not
the same as having headroom: it means the page has no trustworthy reading for that model
right now, because the reading is missing, expired, or too old to trust. Unknown is never
treated as "probably fine."

**What each warning means:**

- **Pool at 100 percent**: the model's usage pool is completely used up right now, so
  giving it more work means it will likely queue or refuse.
- **Pool unknown**: the page could not read a fresh number for that model's pool (the
  reading is missing, expired, or too old to trust). Unknown is never treated as "probably
  fine."
- **Retired model**: a saved or imported plan names a model that is no longer in use
  (for example Sonnet 5, Haiku 4.5, Opus 5 or Fable 5.1). The slot keeps the old name,
  marked "(retired)", and nothing is changed for you; pick a current model when you are
  ready.
- **Same model writing and reviewing one lane**: a lane's writer should not also be that
  lane's own reviewer. Nobody should grade their own work. Opus 5.5 writing and Opus 5.5
  reviewing is allowed, because the reviewer is always a fresh Opus 5.5 that did not write
  the work.

If you keep a flagged choice anyway, the page writes down that you did: it saves the
warning's own message, with a timestamp, into the plan's Decisions section and into that
plan's record tree, so anyone reading the plan later can see it was a deliberate choice,
not an oversight. There is no separate field to type your own reason.

**Swap to the fallback model:** when a filled slot shows a "pool at 100 percent" or "pool
unknown" warning, and that same slot already has a Fallback model set, a "Use fallback"
button appears next to the warning. Pressing it swaps the slot over to its fallback model
right away. The slot's effort becomes the fallback's own effort, or that model's default
effort if the fallback did not specify one. The Fallback field itself is then cleared: it
is a one-way swap, not a trade, so the model you swapped out does not become the new
fallback. If the new model later runs into its own problem, there is nothing left to fall
back to until you set a new fallback by hand. Everything else on the slot stays untouched:
the lane title, the owned paths, and, for a writer slot, its reviewer.

**Using it on the phone:** the whole page works down to a 375-pixel-wide screen, which is
narrower than an iPhone screen held upright, so it fits without pinching or side-scrolling.
Dragging works with a finger the same way it works with a mouse, and tap-then-tap is there
as a fallback for anywhere a drag feels fiddly. In particular, tap a card on the phone to
open the same Move menu. Phone access goes through the same
Tailscale link as the rest of the dashboard, and it can write plan files back to this Mac,
inside a restricted set of folders. The write endpoint refuses, and the folder picker
hides, the docs folders for OptimuMedicine, NEW OPTIMUMEDICINE, Finances, and Family
budget, because those projects carry a confidentiality boundary; that list lives in the
server code (`collector/lib/lane-planner-api.js`, `DEFAULT_DENY`) and can be extended
through `config.json` under `lanePlanner.fence.deny`. It will always ask you to confirm
before it overwrites a file that already exists.

**Saved layouts:** if you save a layout by name, it is written to
`/Users/anthony/Projects/ai-usage-dashboard/data/lane-layouts.json` on this Mac, the same
local `data/` folder everything else in this app keeps its state in. It never leaves this
machine. From the page you can reload a saved layout, delete one, or start from the
built-in "Last run shape" preset, which mirrors the 2026-09-04 parallel run.

**Run view:** the page mounts the Run view beneath the plan preview, where it shows live progress for an active or completed run tree. It starts on a default run tree path (`<target directory>/runs/<plan id>`, for example `/Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2`); type a different path or keep the default, then click Refresh, or press Enter in that path field, to reload it. The lane strip renders one card per lane with its current state color (planned, running, landed, reviewed, merged, deployed, or blocked), its assigned model, its review tier, and when it was last updated, alongside the published lane board link (shown as a clickable link only when it is a real web address). Below the lane strip, the recent logs list shows the last ten log event titles from that run tree, each one taken from that log's own heading when available. It also reloads on its own every 60 seconds while the page is visible, and it pauses that automatic reload while the browser tab is in the background. If the run tree folder exists but has no lane files in it yet, the lane strip says "No lanes found in this run tree." If the path could not be read at all, whether because it is the wrong path, outside the folders the page is allowed to read, or has no `lanes` folder there, it says "Failed to load run" followed by the reason. The one exception is the very first automatic load right after the page opens: if the run tree simply does not exist yet at that path, the Run view shows a quiet "No run tree yet at `<path>`. Write the plan, or enter another path and press Refresh." message with no alert, and only a Refresh you press yourself (or Enter in the path field) shows the "Failed to load run" error for that same path. The Run view never writes to disk.

**Teams and Chart view:** the page supports organizing lanes into distinct teams and switching between views:

Writing a plan replaces an existing Teams section in full and drops any hand-written text inside it. The Write dialog warns before that happens.

- **View toggle:** in the header next to the theme toggle, you can switch between the standard column **Board** and the visual **Chart** view. Your selection is remembered in your browser.
- **Teams strip:** located above the model tray, the Teams strip displays all defined teams. You can add new teams with the "+ Add team" button, or edit each team's name, mandate, reviewer model and effort, and loop review parameters (max rounds, judge model and effort, and stop condition).
- **Assigning lanes to teams:** each slot on the board and the Integration lane has a Team dropdown so you can assign lanes to any team.
- **Moving lanes in Chart view:** in the visual chart, click or tap a lane card, or focus it and press Enter, to open the move menu and choose a destination team. The plan layout updates immediately.
- **Chart modes:** inside Chart view, use the keyboard-reachable Planned / Live control. Planned is selected when the page opens. Live maps lane progress onto active run data without modifying the plan, and the choice is not saved.
- **Team edges:** each team card has Hands to and Depends on fieldsets. Check another team to add its id to that edge list, or clear the checkbox to remove it. A team is never offered as its own edge target.
- **Team loop defaults:** every new team starts with a maximum of 3 rounds, no judge, and no stop condition. When you choose a judge while Stop on is empty, the page fills in `the landing review returns PASS` (or the catalog's shared default). If you already typed a stop condition, choosing or clearing a judge leaves your text unchanged.
- **Stable team ids:** a new team gets an automatically generated id. Renaming the team never changes its id, so existing lane assignments and team edges remain attached.
- **Safe team deletion:** deleting a team moves all lanes assigned to that team into the first remaining team so no lane is ever orphaned. A plan must keep at least one team, so the delete button is disabled when only one team remains.
- **Team warnings:** if a team configuration triggers a warning (for example, if a team has no member lanes, or a team reviewer grades its own lane model), a warning badge appears directly on the team card with a "Keep anyway" button that saves your deliberate override into the plan's Decisions section.
- **Automatic plan migration:** loading any older plan, preset, or saved layout automatically upgrades it to schema version 2, creating an "All lanes" team for non-integration lanes and an "Integration" team for the integration lane so nothing is lost.

## Where the data lives

Everything this tool collects stays on your own Mac, in this project's `data/` folder —
nothing is uploaded, shared, or sent to any outside service. The dashboard web address
(`http://127.0.0.1:8990`) only works from this Mac; it isn't reachable from the internet
or from any other device. No passwords, API keys, or account credentials are ever stored
or logged by this tool — it only reads the usage numbers that Claude, Codex, and
Antigravity already keep on your machine or make available through their own official
channels.
