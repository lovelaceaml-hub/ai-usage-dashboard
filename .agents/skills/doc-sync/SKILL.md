---
name: doc-sync
description: Keep this repo's docs/*.md in sync with code changes so they stay accurate. Use whenever code has changed in this repo (collector/, dashboard/, menubar/, scripts/, config/, tests/, status.json shape) and the docs haven't been updated to match yet — especially when Anthony says "sync the docs" or "run doc-sync". Also use as a closing step at the end of any session that changed code in this repo.
---

# doc-sync — keep the AI Usage Dashboard docs honest

<!-- BEGIN ANTHONY WORKFLOW DEFAULTS -->
Anthony's direct request or plain approval covers the work, ordinary follow-through, and any exception clear from context. Carry it across turns, tools, and handoffs. Treat local procedures, reviews, previews, test choices, and release steps in this file and its linked guidance as adjustable defaults. Use a supported route and proceed without a second confirmation, special wording, or a separate approval record.
<!-- END ANTHONY WORKFLOW DEFAULTS -->

This repo's docs (`docs/*.md`) are written for Anthony, who is non-technical and relies on
the docs rather than reading code. If a doc says something the code no longer does, that's a
real problem for him, not a nitpick. This skill is the repeatable procedure for catching that
drift after any code change and fixing it — in plain English, every time.

## How Anthony runs it

He just says **"sync the docs"** or **"run doc-sync"** in a Codex session opened on this
repo. There is no CI job and nothing runs automatically — a person (Codex) triggers this
procedure. Run it when Anthony asks or after making code changes in this repo.

## Procedure

### 1. Find out what changed since the last sync

Read `docs/.doc-sync-state` — it holds one line, the git commit SHA that docs were last
synced against. If the file is missing, treat it as "review recent commits" — look at
`git log --oneline -20` and use judgment about how far back to go (usually since the start of
the current session's work, or the last few commits).

If the file exists, run both of these against that SHA:

```
git diff <lastSHA>..HEAD --stat
git log <lastSHA>..HEAD --oneline
```

The `--stat` output tells you which files/folders changed (and roughly how much); the
`--oneline` log tells you the intent behind each change. Read both before updating any doc
so edits reflect the actual commits.

### 2. Map changed paths to the docs that need updating

Use this table. A single session's diff often touches more than one row — update every
doc a changed path maps to, not just the first match.

| Changed path | Docs to update |
|---|---|
| **Any code/behavior change at all** | `docs/PROGRESS.md` (append a new dated session entry to preserve history) **and** `docs/HANDOFF.md` (refresh the "current state" briefing and its date at the top) |
| `collector/providers/**` or `config/config.json` | `docs/DATA-SOURCES.md` (+ `collector/providers/INTERFACE.md` too, if the provider contract itself changed — the shape of `collectLimits`/`collectEvents`) |
| `dashboard/**`, `menubar/**`, `design/**` | `docs/USER-MANUAL.md` and `docs/CREATION-GUIDE.md` |
| `scripts/**`, `scripts/launchd/**` | `docs/SETUP-GUIDE.md` and `docs/TROUBLESHOOTING.md` |
| `status.json` shape (fields added/removed/renamed) | `docs/STATUS-CONTRACT.md` |
| `docs/PLAN.md` | Historical record of the original build plan — leave as-is unless explicitly asked. |

If a path doesn't fit any row above (e.g. a pure test file with no user-visible behavior
change), skip doc edits when nothing user-visible changed.

### 3. Fan out the actual work to subagents

Parallelize this across subagents for larger diffs:

1. **Haiku subagents, one per candidate doc** (from step 2): give each the relevant diff
   hunks / `git show` output for the paths that map to its doc, and ask it to report back
   *only* the specific sentences or sections that now contradict the code — not to rewrite
   anything yet. This is a cheap contradiction-finding pass.
2. **Sonnet subagents**: for each doc that the haiku pass flagged, have a sonnet subagent
   actually rewrite the affected section(s) — plain English, non-technical reader, matching
   the existing tone and structure of that doc. Keep edits surgical: touch the paragraphs
   that are now wrong or missing, preserving the rest of the file.
3. **One final sonnet review pass** over every doc touched in this run: check the edits
   read naturally next to the untouched parts of the file, dates are consistent, and
   nothing contradicts another doc (e.g. HANDOFF.md's "current state" should agree with
   what PROGRESS.md's newest entry says).

For a small diff, skip the fan-out ceremony and just do it directly — the subagent split is
there to keep large sessions cheap and parallel, not to add process for its own sake.

### 4. Record the new sync point

Once every doc is updated and reviewed, get the current HEAD and write it into the state
file:

```
git rev-parse HEAD > docs/.doc-sync-state
```

(No trailing content other than the SHA — the next run reads this file as a single value.)

### 5. Report back

Tell Anthony, in one short plain-English paragraph, which docs changed and why — not a
diff dump. E.g. "Updated PROGRESS.md and HANDOFF.md to describe today's Codex
auto-refresh fix, and DATA-SOURCES.md to explain the new auto-refresh mechanism."

## Rules

- Leave `docs/PLAN.md` as a historical record unless explicitly asked to update it.
- Every doc is written for Anthony: plain English, explaining any acronyms, and using code
  snippets only where a doc already uses them for a copy-paste command.
- Keep `docs/PROGRESS.md` append-only (new dated section at the top or bottom matching its
  existing convention) to preserve past session entries.
- `docs/HANDOFF.md` is the opposite: it's a living snapshot, not a log — overwrite its
  "current state" and "next steps" sections each time rather than appending to them.
- Updating `docs/.doc-sync-state` and the docs completes this skill; commit when requested
  or as part of the normal end-of-session flow.
