# Lane Planner

A new page on your own AI Usage Dashboard where you lay out a parallel plan by dragging model cards onto role slots (writers, reviewers, critics, researchers), set how many of each with plus and minus buttons, pick the effort for each one, and then let the page write the plan's lane list, its Runner line, its kickoff prompt, and its record tree for you. It reads your live pool percentages and puts a red badge on a choice that breaks a routing rule, but it never stops you: you can keep any warning and the reason is written into the plan. It works on your phone through the Tailscale address you already use. When it ships the link is http://127.0.0.1:8990/lane-planner on the Mac and https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/lane-planner on the phone.

## Context

Why this exists: the 2026-09-04 parallel-planning run ended with a recorded next request, at /Users/anthony/Projects/docs/runs/2026-09-04-speed-first-parallel/decisions/2026-09-04-next-request-lane-planner.md, asking for a visual way to compose the lane list instead of hand writing setup line blocks. Under the Speed first, parallel by default policy every plan now carries a lane list, a plan-level Runner line, an integration lane, and a record tree at docs/runs/<plan-id>/. Building each of those by hand is slow and easy to get subtly wrong.

What already exists and is reused rather than rebuilt:

- The AI Usage Dashboard at /Users/anthony/Projects/ai-usage-dashboard: a Node 24 zero-dependency collector serving a static dashboard on loopback port 8990, reachable from the phone through Tailscale.
- Live pool data at /Users/anthony/Projects/ai-usage-dashboard/data/status.json, served at GET /api/status.
- The record tree builder /Users/anthony/.claude/scripts/new-run-tree.sh and the board renderer /Users/anthony/.claude/scripts/lane-board.mjs. Both are already built and this plan does not modify either one.
- The routing table at /Users/anthony/.claude/skills/steps/references/routing.md, which is where the model cards come from.
- The reference run to mirror: /Users/anthony/Projects/docs/runs/2026-09-04-speed-first-parallel/.

## Decisions locked

Locked in the interview on 2026-09-05. Anthony's gate phrase was "I'm ready to plan".

1. Home: a page inside the AI Usage Dashboard (repo /Users/anthony/Projects/ai-usage-dashboard), served by the existing collector HTTP server, with a fenced Write API. Phone access through the existing Tailscale path only; the collector keeps binding to loopback, which is the project contract.
2. Output: two modes. "New plan" writes a fresh plan file from a template with the lane layout filled in. "Update lanes" edits an existing plan file. Both seed the record tree by running /Users/anthony/.claude/scripts/new-run-tree.sh.
3. Update rule: in "Update lanes" mode the page matches lanes by lane number, rewrites only each lane's setup line block directly under its `### Lane N:` header, keeps every other line (work orders, acceptance criteria, allowlist blocks) byte for byte, appends new lanes at the end of the Lanes section with an empty work-order stub, and flags lanes present in the file but absent from the layout. It never deletes them. It also rewrites the plan-level `Runner:` line if present, else inserts it directly under the `## Lanes` header.
4. Counts: plus and minus steppers per role create empty slots. A slot is filled by dragging a model card onto it or by tapping the slot and then tapping a card. The count of a role is the number of slots.
5. Reviewers: every writer lane has one reviewer slot, default Sonnet 5 · high. The integration lane (always present, auto-added, runs last) has one completion reviewer slot, default Opus 5 · high. Rule: whoever writes never grades their own work, so the same model as writer and reviewer on one lane is a warning.
6. Rule checks warn, they never block. A red badge on the slot plus a one-line reason. The reasons are: the card's gating pool is at 100 percent; the card's pool is unknown (missing, expired, or stale window, and unknown is never zero); Opus 5 or Fable dropped into a writer, critic, or researcher slot; the same model writing and reviewing one lane; Fable in any slot other than coordinator. Anthony's override wins: a kept warning is written into the plan's Decisions log section and into docs/runs/<plan-id>/decisions/ as a dated override note.
7. Extras included in version 1: saved layouts (save by name, reload, delete) plus a built-in preset "Last run shape" that mirrors the 2026-09-04 run (1 critic Opus 5, 4 writers, 1 empty researcher slot, integration with Opus 5 completion review); the kickoff prompt printed at the bottom with a copy button; an effort picker per filled slot (low, medium, high, xhigh, max, with only low, medium, high offered for Antigravity models); phone drag support (touch drag and tap-to-assign), and the page must be fully usable at a 375 px wide viewport.
8. Phone can write, fenced: the Write API accepts target paths only under /Users/anthony/Projects/docs/ or /Users/anthony/Projects/<one folder>/docs/ (after realpath resolution, no symlink escape, no `..`), refuses any other path with 400; never overwrites an existing file unless the request carries confirm: true and the SHA-256 of the file as it was when the preview was produced (a mismatch returns 409 with a fresh preview); runs new-run-tree.sh only with validated arguments (docs dir inside the fence, plan id matching ^[a-z0-9][a-z0-9-]{2,79}$, plan path inside the fence) and never through a shell string; returns the written paths and the script output.
9. Builder: Gemini 3.8 Flash (High) now, run through Antigravity's `agy` CLI non-interactively in each lane's own worktree, following the exact command recorded in /Users/anthony/.claude/skills/codex-dispatch/SKILL.md under "Spill rule". Codex primary is at 100 percent until Thursday 2026-09-10 at 3:50 PM, so Luna is unavailable, and Anthony chose Gemini now rather than waiting. Claude reviews every lane: Fable reads each diff on landing, and an Opus 5 · high completion review runs at integration because the work is user-facing.
10. Runner for this plan: coordinator. One Fable chat launches every lane in the background, reads each result, and runs the integration lane.

Defaulted and immaterial, listed for the record. Anthony saw these and did not change them.

- Model cards, derived from the routing table at /Users/anthony/.claude/skills/steps/references/routing.md: Fable 5.1 (coordinator only, not droppable into work slots), Opus 5, Sonnet 5, Haiku 4.5, gpt-5.6-luna, gpt-5.6-sol, gpt-5.6-terra, GPT-5.3 Codex Spark, Gemini 3.8 Flash, Gemini 3.1 Pro. Each card shows its gating pool's live utilization percent and reset time from status.json, and shows "unknown" when the window is missing, expired, or stale.
- Pool mapping (provider.windows[].key in status.json): Claude models use claude `seven_day` (Fable uses `seven_day_fable`) and the card also shows `five_hour`; Luna, Sol, and Terra use codex `primary`; Spark uses codex `spark` and `spark_weekly`; Gemini models use antigravity `gemini_bucket` and `gemini_weekly_bucket`. A card shows the worst of its two windows and the reset time of that window.
- The integration lane is always present, always last, Fable as coordinator, and depends on every other lane. Its hygiene line defaults to a Gemini 3.8 Flash (Low) sweep before review, with Haiku 4.5 · low as the fallback text.
- Each writer slot takes a lane title (required) and owned absolute paths (optional, one per line, which become the allowlist block). Critic slots default to the title "Attack this plan" with the read-only attack mandate text. Researcher slots take a title and write to docs/runs/<plan-id>/research/.
- Plan id defaults to today's date plus a slug of the plan title, for example 2026-09-05-lane-planner. Target docs folder defaults to /Users/anthony/Projects/docs (cross-project) with a picker listing every /Users/anthony/Projects/<folder>/docs that exists.
- Saved layouts live at /Users/anthony/Projects/ai-usage-dashboard/data/lane-layouts.json. The data/ folder is gitignored local state and is never committed.
- Visual style: reuse the design tokens of /Users/anthony/Projects/docs/runs/2026-09-04-speed-first-parallel/board/rule-diagram.html (light and dark palettes, Archivo display font, IBM Plex Sans body, IBM Plex Mono) and stay consistent with /Users/anthony/Projects/ai-usage-dashboard/dashboard/style.css. This is the locked visual direction for the build-polished-apps handoff, so there is no separate design interview.
- Record tree for this plan: /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/, created with: `bash /Users/anthony/.claude/scripts/new-run-tree.sh /Users/anthony/Projects/docs 2026-09-05-lane-planner /Users/anthony/Projects/docs/PLAN-lane-planner.md`
- Accepted gap on the Sol critique: the read-only Sol runner cannot run before Thursday because Codex primary is at 100 percent. Lane 0 is the Opus 5 attacker (required for user-facing work anyway); the Sol brief is written to research/sol-brief.md by the kickoff chat; the integration lane runs the Sol critique through the codex-dispatch read-only runner only if status.json shows codex primary below 100 percent at integration time. Otherwise the completion report states plainly that Sol did not run, and its findings ship as follow-up lanes when it does. No fixed waiting window is a completion gate.

## Settled interfaces

Lane 1 owns these interfaces. Lane 2 and Lane 3 build against them without renegotiating them. If a lane finds a genuine defect in one of them, it stops and asks Anthony one question rather than diverging.

### Layout JSON schema (version 1)

```json
{
  "schemaVersion": 1,
  "title": "Lane Planner",
  "planId": "2026-09-05-lane-planner",
  "targetDocsDir": "/Users/anthony/Projects/docs",
  "mode": "new" | "update",
  "existingPlanPath": null | "/abs/path.md",
  "runner": "coordinator" | "fresh-chats",
  "coordinator": { "modelId": "fable-5-1" },
  "lanes": [
    { "id": "L0", "role": "critic", "title": "Attack this plan", "modelId": "opus-5", "effort": "high", "readOnly": true, "dependsOn": [] },
    { "id": "L1", "role": "writer", "title": "...", "modelId": "gemini-3.8-flash", "effort": "high", "ownedPaths": ["/abs/path"], "reviewer": { "modelId": "sonnet-5", "effort": "high" }, "dependsOn": [] },
    { "id": "L2", "role": "researcher", "title": "...", "modelId": "gemini-3.8-flash", "effort": "high", "readOnly": true, "dependsOn": [] },
    { "id": "L9", "role": "integration", "title": "Integration", "modelId": "fable-5-1", "completionReviewer": { "modelId": "opus-5", "effort": "high" }, "hygiene": "gemini-3.8-flash-low", "dependsOn": ["L0", "L1", "L2"] }
  ],
  "overrides": [ { "slotId": "L1", "code": "pool-full", "message": "...", "keptAt": "2026-09-05T15:00Z" } ]
}
```

### How lane ids are assigned

Ids are assigned in this fixed order: critics first starting at L0, then writers, then researchers, then the integration lane last. The integration lane always carries the highest id in the layout.

### Module exports (Lane 1)

- `dashboard/lane-planner/catalog.js` exports `MODELS` (each entry: id, label, runtime, provider, poolKeys as [primary window key, secondary window key], allowedRoles, efforts, coordinatorOnly flag), `ROLES` (writer, reviewer, critic, researcher, integration, coordinator), `DEFAULTS` (reviewer sonnet-5 high, completion reviewer opus-5 high, hygiene line), and `PRESETS` (containing the "Last run shape" preset).
- `dashboard/lane-planner/rules.js` exports `checkLayout(layout, status)` returning an array of warnings shaped `{ slotId, code, message }`, and `poolStateFor(modelId, status)` returning `{ percent | null, resetsAt | null, unknown: boolean, reason }`. Warning codes: `pool-full`, `pool-unknown`, `fanout-on-opus-or-fable`, `writer-grades-self`, `fable-in-work-slot`, `missing-critic`.
- `dashboard/lane-planner/generator.js` exports:
  - `renderNewPlan(layout)` returning the full Markdown plan text: H1 from layout.title, a Context stub, `## Lanes` with the `Runner: <coordinator | fresh-chats>` line, one `### Lane N: Title` block per lane with the exact setup line format below, the integration lane last and depending on all others, the allowlist block for each writer lane with its owned paths, `## Decisions log` including any kept override warnings as dated lines, `## Build log` with a baseline placeholder line, and `## Kickoff` with the Parallel kickoff prompt.
  - `renderLanesPatch(existingPlanText, layout)` returning `{ text, report }`, applying decision 3 exactly. The setup line block is defined as the lines from the `Setup:` line through the last of the consecutive Worktree, Depends on, Agents, Reviewers, and Hygiene lines directly under the header. Everything else is preserved. The report lists updated, appended, and flagged-missing lanes.
  - `renderLaneSeeds(layout, planId)` returning the front matter text for each `lanes/L<N>.md` in the record tree's exact field set (lane, title, state, model, runner, worktree, review, depends_on, updated).
  - `renderKickoff(layout, planPath, runTreePath)` returning the kickoff prompt text: `Run the <Project Name> plan in parallel at <plan path>`, a blank line, `Read first: <plan path> (including its Build log) and <run tree>/INDEX.md`, then `Critique: Lane 0, <plan path>`.

### Setup line format the generator emits

```
### Lane <N>: <Title>
Setup: <model> · <effort> (fallback: <model> · <effort>) · Lane: <Codex | Claude | Antigravity> · Review: <controller | controller + independent | none>
  Claude: <model · effort (fallback)>
  Codex: <model · effort (fallback)>
  Antigravity: <model · effort (fallback)>
Worktree: <absolute path or "shared, single writer" or "none (read-only)">
Depends on: <lane IDs or none>
Agents: <none or named>
Reviewers: controller=<exact runtime/model>; independent=<exact runtime/model or none>
Hygiene: <sweep line>
```

### API routes (Lane 3)

All routes are handled by `handleLanePlannerRequest(req, res, deps)` in collector/lib/lane-planner-api.js, which returns true when it handled the request.

- `GET /lane-planner` serves dashboard/lane-planner/index.html.
- `GET /api/lane-planner/targets` returns `{ dirs: [absolute docs dirs inside the fence that exist] }`.
- `GET /api/lane-planner/plans?dir=<abs>` returns `{ plans: [{ path, title, lanes: [{ id, title }] }] }` for PLAN-*.md files in that fenced dir, lanes read from their `### Lane N:` headers.
- `GET /api/lane-planner/plan?path=<abs>` returns `{ path, text, sha256 }` for one fenced plan.
- `GET /api/lane-planner/layouts` returns `{ layouts: [{ name, savedAt }] }`; `GET /api/lane-planner/layouts/:name` returns the saved layout object; `PUT /api/lane-planner/layouts/:name` saves it; `DELETE /api/lane-planner/layouts/:name` removes it. Names must match `^[a-z0-9][a-z0-9-]{0,39}$`. Storage is the JSON file at /Users/anthony/Projects/ai-usage-dashboard/data/lane-layouts.json.
- `POST /api/lane-planner/preview` takes `{ layout }` and returns `{ targetPath, exists, sha256, text, diff, report, runTreeCommand }`. In update mode `diff` is a unified diff and `text` is the patched file; in new mode `diff` is null.
- `POST /api/lane-planner/write` takes `{ layout, confirm, sha256 }` and returns `{ planPath, runTreePath, scriptExitCode, scriptOutput, written: [...] }`.
- Any unknown /api/lane-planner path returns 404 with a JSON body.
- Request bodies are limited to 512 KB. A JSON parse error returns 400.

### The fence rule

A target path is accepted only when, after realpath resolution of the path and every parent, it sits under /Users/anthony/Projects/docs/ or under /Users/anthony/Projects/<one folder>/docs/. A `..` segment, a symlink whose resolved target leaves the fence, and any other path all return 400. An existing file is never overwritten unless the request carries `confirm: true` and the `sha256` of the file exactly as it was when the preview was produced; a mismatch returns 409 together with a fresh preview. The record tree script is invoked as `spawn('bash', [script, docsDir, planId, planPath])` with a 60 second timeout, never through a shell string, and only after the docs dir and plan path pass the fence and the plan id matches `^[a-z0-9][a-z0-9-]{2,79}$`. Writes go to a temp file first and are then renamed into place.

## Lanes

Runner: coordinator (one Fable chat)

Lanes 0 through 4 launch together in one message. Lane 5 runs last, after every other lane has landed or is recorded as blocked with a stated reason.

### Lane 0: Attack this plan

Setup: Opus 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: none
  Claude: Opus 5 · high (fallback: Opus 5 · xhigh)
  Codex: gpt-5.6-sol · high (fallback: none, codex primary is at 100 percent until Thu 2026-09-10 3:50 PM)
  Antigravity: gemini-3.1-pro-high · high (fallback: gemini-3.8-flash-high · high)
Worktree: none (read-only)
Depends on: none
Agents: one Opus 5 read-only Claude subagent
Reviewers: controller=none (this lane is the reviewer); independent=none
Hygiene: none (read-only critic lane)

#### Execution envelope
- Project / unit: Lane Planner: Lane 0: Attack this plan
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md, /Users/anthony/.claude/skills/steps/references/parallel.md
- In scope: a written adversarial critique of this plan file only
- Protected / out of scope: every file in /Users/anthony/Projects/ai-usage-dashboard, every other lane's work, git state. This lane writes exactly one file.
- Acceptance: research/attack-opus.md exists and contains severity-ranked objections with evidence for each, or states plainly what it checked
- Verify: the reviewer reads its own output back and confirms every objection names a specific line, decision, or interface in the plan
- Completion output: the objection list, its severity ranking, and the evidence for each
- Record file: /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/lanes/L0.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md

Mandate, quoted verbatim into the subagent's brief: "All material objections, severity-ranked, with evidence for each. Fewer than 5 objections is allowed only if it states plainly what it checked. Approval (looks good, no issues) is not an allowed output."

Work order:
1. Read the plan file in full, including this Settled interfaces section and every lane's acceptance criteria.
2. Write the objections to /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/research/attack-opus.md, severity ranked, evidence for each.
3. Do not edit the plan, the repo, or any other lane's files.

Also owned by the kickoff chat, not by this subagent: write the Sol brief to /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/research/sol-brief.md. The brief says: argue against the plan at /Users/anthony/Projects/docs/PLAN-lane-planner.md; identify missing decisions, unsafe assumptions, untestable acceptance criteria, scope creep, rollback gaps, and sections too ambiguous for the implementer. Dispatch it through the codex-dispatch read-only runner only if a fresh read of status.json shows codex primary below 100 percent at preflight. Otherwise record `blocked: codex primary 100 percent, resets Thu 2026-09-10 3:50 PM` in lanes/L0.md and move on.

Lane 5 rules on every objection in decisions/.

### Lane 1: Plan generator and catalog

The pure module layer: no server, no DOM, no network. This is the lane the other two build against.

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Thu 2026-09-10 3:50 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1
Depends on: none
Agents: none (a Sonnet 5 · high helper subagent in the same worktree is the declared spill target)
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high at Lane 5
Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)

```allowlist
# Lane 1 owns these paths inside its own worktree.
# After merge they land at the same relative paths in /Users/anthony/Projects/ai-usage-dashboard.
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1/dashboard/lane-planner/catalog.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1/dashboard/lane-planner/rules.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1/dashboard/lane-planner/generator.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1/tests/lane-planner-generator.test.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1/tests/lane-planner-rules.test.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1/tests/fixtures/lane-planner/
```

#### Execution envelope
- Project / unit: Lane Planner: Lane 1: Plan generator and catalog
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/AGENTS.md
- In scope: only the files in the allowlist block above
- Protected / out of scope: collector/ (Lane 3 owns the server), dashboard/index.html, dashboard/app.js, dashboard/style.css, dashboard/tabs/, docs/ (Lane 4), data/, providers/, db.js, status-writer.js, menubar/, and the two record tree scripts under /Users/anthony/.claude/scripts/
- Acceptance: the three modules exist and export exactly the names in Settled interfaces; both test files pass under `node --test`; the tests prove the seven claims listed in the work order below
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1 && node --test 'tests/lane-planner-*.test.js'` and `node --check dashboard/lane-planner/catalog.js dashboard/lane-planner/rules.js dashboard/lane-planner/generator.js`
- Completion output: the lane file facts, the changed file list, the test output, and any limitation
- Record file: /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/lanes/L1.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md

Work order:
1. Write catalog.js with the ten model cards from the Decisions locked list, their pool key pairs from the pool mapping, their allowed roles, their effort lists (Antigravity models get low, medium, high only), and the coordinatorOnly flag on Fable 5.1.
2. Write rules.js with `poolStateFor` and `checkLayout` covering the six warning codes. A missing window, an `expired: true` window, or a `stale: true` provider yields `unknown: true` with a reason string, never a percent of zero.
3. Write generator.js with the four exported functions described in Settled interfaces. Emit the setup line block exactly as formatted there. Emit no em dash and no en dash in any generated text.
4. Write the fixtures under tests/fixtures/lane-planner/: a sample layout JSON, a sample existing plan containing real work-order prose and an allowlist block, and the expected patched output.
5. Write the two test files. They must prove: the patch preserves every non-setup line byte for byte; an appended lane gets a stub; a lane present in the file but absent from the layout is flagged and not deleted; the generated headers parse with new-run-tree.sh (run the script against a temp copy of the generated plan in a temp docs dir and assert lanes/L1.md exists); each warning code fires for its own case; an unknown pool reads as unknown and not zero; and no generated text contains an em dash or an en dash.
6. Do not import anything from collector/ and do not touch the DOM. These modules must run under plain `node`.

### Lane 2: The page

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller + independent
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Thu 2026-09-10 3:50 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L2
Depends on: none (builds against the Settled interfaces, not against Lane 1's landed files)
Agents: none (a Sonnet 5 · high helper subagent in the same worktree is the declared spill target)
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high at Lane 5 with the build-polished-apps fidelity, accessibility, function, and performance gates
Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)

```allowlist
# Lane 2 owns these paths inside its own worktree.
# After merge they land at the same relative paths in /Users/anthony/Projects/ai-usage-dashboard.
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L2/dashboard/lane-planner/index.html
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L2/dashboard/lane-planner/app.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L2/dashboard/lane-planner/style.css
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L2/dashboard/index.html
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L2/tests/lane-planner-page.test.js
```

#### Execution envelope
- Project / unit: Lane Planner: Lane 2: The page
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md, /Users/anthony/Projects/docs/runs/2026-09-04-speed-first-parallel/board/rule-diagram.html
- In scope: only the files in the allowlist block above. In dashboard/index.html this lane inserts exactly one line, a "Lane Planner" link in the header area pointing to /lane-planner, and changes nothing else in that file.
- Protected / out of scope: dashboard/app.js, dashboard/lib.js, dashboard/style.css, dashboard/tabs/, dashboard/vendor/, everything under collector/, Lane 1's three modules, docs/, data/
- Acceptance: the page loads against the running collector (or any static server run from the dashboard folder, since browser modules do not load from file:// URLs); every journey in the work order below is reachable by mouse, by touch at 375 px, and by keyboard alone; no external network resource is referenced; the static test passes
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L2 && node --test tests/lane-planner-page.test.js` and `node --check dashboard/lane-planner/app.js`, plus a browser walkthrough at desktop width and at 375 px
- Completion output: the lane file facts, the changed file list, the walkthrough evidence including a 375 px screenshot, and any limitation
- Record file: /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/lanes/L2.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md

Work order:
1. Build index.html, app.js, and style.css as vanilla ES modules with no build step and no dependencies. Define the light and dark palettes from the rule diagram tokens (Archivo display, IBM Plex Sans body, IBM Plex Mono) and stay consistent with the dashboard's existing style.css.
2. Model card tray: cards come from catalog.js, each with a live pool badge fetched from `GET /api/status` every 60 seconds. An unknown window shows the word "unknown", never a zero.
3. Role columns: Writers, Critics, Researchers, plus the fixed Integration lane card. Reviewers are shown inline on each writer lane rather than as their own column. Each role has plus and minus steppers that add and remove empty slots.
4. Assignment: slots accept a drop (HTML5 drag and drop on desktop, a pointer events fallback for touch) and also accept tap-to-assign (tap the slot, then tap a card).
5. Per-slot controls: a title field (writers and researchers), an owned-paths textarea (writers), and an effort picker limited to the model's own efforts.
6. Warnings render as red badges carrying the message plus a "Keep anyway" action that records the override into the layout's `overrides` array.
7. Preview pane: the generated Markdown, produced by running generator.js in the browser, plus the kickoff prompt with a copy button.
8. Layouts menu: save as, load, delete, and the built-in "Last run shape" preset, backed by the Lane 3 layouts API.
9. Write dialog: a mode toggle (New plan or Update lanes); a target docs folder picker from `GET /api/lane-planner/targets`; an existing plan picker in update mode from `GET /api/lane-planner/plans?dir=`; a preview step calling `POST /api/lane-planner/preview` that shows the resulting file text (new) or a unified diff (update) plus the report of updated, appended, and flagged lanes; then a Confirm step calling `POST /api/lane-planner/write` with `confirm: true` and the preview's sha256, showing the written paths, the record tree script output, and a link to the plan path.
10. Keyboard: every slot and every card is reachable by Tab; Enter assigns the focused card to the selected slot; Escape clears the selection. Drop zones carry aria-labels and warnings are announced through a live region.
11. 375 px layout: the columns stack and the card tray becomes a horizontal scroller.
12. Until Lane 3 lands, the page works against the interface contract using a small in-page mock that activates when a fetch returns 404, so this lane can be verified on its own. Lane 5 decides whether the mock is removed; if it is kept it lives behind a `?mock=1` query flag.
13. tests/lane-planner-page.test.js is a static test: the three files exist, app.js passes `node --check`, none of the three contains an em dash or an en dash, every referenced path is local, and index.html carries the required landmarks (a main or role="application" region, aria-labels on the drop zones, and a live region for warnings).

### Lane 3: Server API and fenced Write

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller + independent
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Thu 2026-09-10 3:50 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L3
Depends on: none (builds against the Settled interfaces)
Agents: none (a Sonnet 5 · high helper subagent in the same worktree is the declared spill target)
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high at Lane 5, security and privacy first (path fence, overwrite guard, argument validation, no shell string)
Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)

```allowlist
# Lane 3 owns these paths inside its own worktree.
# After merge they land at the same relative paths in /Users/anthony/Projects/ai-usage-dashboard.
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L3/collector/lib/lane-planner-api.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L3/collector/lib/http-server.js
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L3/tests/lane-planner-api.test.js
```

#### Execution envelope
- Project / unit: Lane Planner: Lane 3: Server API and fenced Write
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/collector/lib/http-server.js
- In scope: only the files in the allowlist block above. In http-server.js this lane adds exactly one import line, the deps wiring, and one early call `if (handleLanePlannerRequest(req, res, deps)) return;` at the top of `handleRequest`. Nothing else in that file changes. Lane 3 is the only lane that touches http-server.js.
- Protected / out of scope: the bind address (the collector stays on loopback, this is the project contract), providers/, db.js, status-writer.js, menubar/, dashboard/ (Lanes 1 and 2), docs/ (Lane 4), data/usage.db
- Acceptance: every route in Settled interfaces answers with the documented shape; the fence, the overwrite guard, and the argument validation each have a passing test; the existing suite still passes
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L3 && node --test tests/lane-planner-api.test.js && npm test` and `node --check collector/lib/lane-planner-api.js collector/lib/http-server.js`
- Completion output: the lane file facts, the changed file list, the test output, and any limitation
- Record file: /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/lanes/L3.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md

Work order:
1. Write collector/lib/lane-planner-api.js exporting `handleLanePlannerRequest(req, res, deps)` which returns true when it handled the request. `deps` is `{ config, generator, layoutsPath, fence, runTreeScript, spawn }`, where `generator` is Lane 1's module at ../../dashboard/lane-planner/generator.js loaded lazily with a dynamic `import()` on the first preview or write request (never a static import, because Lane 1's file does not exist in this lane's worktree; when it is missing, preview and write answer 503 with `{ error: 'generator module missing' }` and Lane 5 verifies the real module after merge), `fence` is `{ roots: ['/Users/anthony/Projects/docs', '/Users/anthony/Projects/*/docs'] }`, and `runTreeScript` is '/Users/anthony/.claude/scripts/new-run-tree.sh'. Injecting `spawn` is what lets the test assert on the argv array.
2. Implement every route in the Settled interfaces API list, using the existing `sendJson` style for responses.
3. Implement the fence rule exactly as written in Settled interfaces: realpath resolution, no `..`, no symlink escape, 400 for anything outside; 409 with a fresh preview on a sha256 mismatch; no overwrite at all without `confirm: true`.
4. Write with a temp file and then rename, so a failed write never leaves a partial plan file and never leaves a temp file behind.
5. Run the record tree script with `spawn('bash', [script, docsDir, planId, planPath])`, a 60 second timeout, and never a shell string. Validate the plan id against `^[a-z0-9][a-z0-9-]{2,79}$` before spawning.
6. When the layout carries overrides, write them to `<runTree>/decisions/<UTC timestamp>-planner-overrides.md`.
7. Cap request bodies at 512 KB and return 400 on a JSON parse error.
8. Add the hook to http-server.js: the import line, the deps wiring, and the single early call at the top of `handleRequest`. Confirm that the existing `/api/...` if-chain and the 405 fallback still behave the same for every existing route.
9. Write tests/lane-planner-api.test.js against temp fence roots and a temp SQLite db, following the pattern in tests/design-static.test.js (`openDb`, `setMeta(db, 'hourly_backfill_v1', 'seeded')`, `startServer({ config: { port: 0, providers: {...}, providerPeakWindows: {} }, db, getStatus: () => ({}) })`). It must prove: 400 for a path outside the fence, 400 for a `..` path, and 400 for a symlink that resolves outside; 409 on a sha mismatch; no overwrite without confirm; the script is invoked with an argv array and never a shell string (assert against a fake spawn); a write inside the fence succeeds and the rename leaves no temp file; layouts round trip through PUT, GET, and DELETE; an unknown /api/lane-planner path returns 404 JSON.

### Lane 4: Documentation

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Thu 2026-09-10 3:50 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L4
Depends on: none
Agents: none (a Sonnet 5 · high helper subagent in the same worktree is the declared spill target)
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none
Hygiene: Gemini 3.8 Flash (Low) link sweep before review (fallback Haiku 4.5 · low)

```allowlist
# Lane 4 owns these paths inside its own worktree.
# After merge they land at the same relative paths in /Users/anthony/Projects/ai-usage-dashboard.
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L4/README.md
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L4/AGENTS.md
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L4/docs/USER-MANUAL.md
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L4/docs/HANDOFF.md
/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L4/docs/CREATION-GUIDE.md
```

#### Execution envelope
- Project / unit: Lane Planner: Lane 4: Documentation
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/README.md
- In scope: only the five documentation files in the allowlist block above. No code files.
- Protected / out of scope: every file under collector/, dashboard/, tests/, data/, menubar/, and the existing active plan line's meaning in AGENTS.md (this lane adds a second active plan link, it does not replace the first)
- Acceptance: the README carries the Lane Planner quick link and the phone URL; USER-MANUAL.md has a Lane Planner section; HANDOFF.md has a new newest-first entry; CREATION-GUIDE.md has the architecture note; AGENTS.md lists this plan as a second active plan; every added link resolves
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L4 && grep -rn $'\xe2\x80\x94\|\xe2\x80\x93' README.md AGENTS.md docs/USER-MANUAL.md docs/HANDOFF.md docs/CREATION-GUIDE.md` returns nothing added by this lane, plus a manual check that every added path and URL exists
- Completion output: the lane file facts, the changed file list, the link check evidence, and any limitation
- Record file: /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/lanes/L4.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md

Work order:
1. README.md: add a Lane Planner quick link (http://127.0.0.1:8990/lane-planner plus the phone URL https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/lane-planner), one bullet in the feature list, and a link to this plan at /Users/anthony/Projects/docs/PLAN-lane-planner.md.
2. docs/USER-MANUAL.md: a new section "Lane Planner" covering what it is, the six steps to lay out a plan and write it, what each warning means, how to use it on the phone, and where saved layouts are stored.
3. docs/HANDOFF.md: a new newest-first entry describing what shipped and how to verify it.
4. docs/CREATION-GUIDE.md: a short architecture note covering the catalog, rules, and generator modules shared by the page and the server, and the write fence.
5. AGENTS.md: add this plan as a second active plan link. Do not remove or reword the existing docs/PLAN-2026-08-USAGE-ACCURACY-REVIEW.md line.
6. Plain language throughout, no em dash, no en dash, and every destination named carries its link inline.

### Lane 5: Integration

Setup: Fable 5.1 · high (fallback: Opus 5 · high) · Lane: Claude · Review: controller + independent
  Claude: Fable 5.1 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-sol · high (read-only critique only, and only if codex primary is below 100 percent)
  Antigravity: gemini-3.1-pro-high · high (fallback: gemini-3.8-flash-high · high)
Worktree: shared, single writer (/Users/anthony/Projects/ai-usage-dashboard on main)
Depends on: L0, L1, L2, L3, L4
Agents: none for the merge; one Opus 5 · high read-only reviewer subagent for the completion review
Reviewers: controller=Claude/Opus 5 · high completion review of the cumulative diff; independent=Codex/gpt-5.6-terra · high · read-only, only if codex primary is below 100 percent, otherwise recorded as not run
Hygiene: Gemini 3.8 Flash (Low) sweep before the completion review (fallback Haiku 4.5 · low)

#### Execution envelope
- Project / unit: Lane Planner: Lane 5: Integration
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md, /Users/anthony/.claude/skills/steps/references/parallel.md
- In scope: merging every lane branch into main, the end to end verification, the collector restart, the walkthrough, the completion review, the Lane 0 rulings, the commits and pushes, the board republish, and the completion report
- Protected / out of scope: the pre-existing dirty files in /Users/anthony/Projects (docs/orchestrator-ledger.csv and docs/daily-briefs/2026-09-01.md through 2026-09-04.md). Leave them exactly as they are and commit only the plan file, the run tree, and the README row. Also out of scope: the collector's bind address, data/usage.db contents, and the two record tree scripts.
- Acceptance: main carries all four lanes' work; the full verification block passes; http://127.0.0.1:8990/lane-planner returns 200 after the restart; the whole journey works at desktop and at 375 px; every Lane 0 objection has a written ruling in decisions/; the completion review passes; both repos are committed and the dashboard repo is pushed
- Verify: the full Verification block below, then the walkthrough in step 6
- Completion output: the completion report leading with the live link, the verification evidence, the review verdicts, and anything Anthony still has to do
- Record file: /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/lanes/L5.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md

Work order, in order:
1. Preflight: confirm the baseline recorded in the Build log still matches HEAD in /Users/anthony/Projects/ai-usage-dashboard, and confirm every lane has landed or is recorded as blocked with a stated reason.
2. Merge L1, then L3, then L2, then L4 into main, one at a time. No conflicts are expected because the lanes own disjoint paths. A conflict inside one lane's owned files is resolved using that lane's own work order; a conflict spanning two lanes' owned files is a planning gap and goes to Anthony as a question.
3. Decide the page mock: remove it if the real endpoints pass; keep it behind `?mock=1` only if it still earns its place.
4. Run the full verification block below.
5. Deploy (this app is local only, so deploy means restarting the collector): `launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector`, then confirm with `curl -s http://127.0.0.1:8990/api/status | head -c 200`.
6. Walkthrough in the in-app browser at desktop width and at 375 px: load the "Last run shape" preset; add a writer slot and drop Gemini 3.8 Flash on it; confirm the pool badge shows a live number; force a warning by dropping Opus 5 into a writer slot and choose Keep anyway; save a layout by name; preview a new plan into the temp fenced folder /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/research/walkthrough/ (create it first); write it; confirm new-run-tree.sh produced the tree; then delete the walkthrough tree.
7. Hygiene sweep: Gemini 3.8 Flash (Low), fallback Haiku 4.5 · low.
8. Completion review: Opus 5 · high over the cumulative diff from the baseline, user-facing so controller plus independent. The independent reviewer is gpt-5.6-terra read-only, run only if status.json shows codex primary below 100 percent; otherwise record plainly that it did not run.
9. Sol critique: run the brief at research/sol-brief.md through the codex-dispatch read-only runner only if codex primary is below 100 percent at this point. Otherwise state in the completion report that Sol did not run and that its findings ship as follow-up lanes when it does.
10. Rule on every Lane 0 objection in /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/decisions/, one ruling per objection, accepted or rejected with a reason. Append the rulings to this plan's Decisions log.
11. Correct accepted findings, rerun the affected verification, and retry the review. Follow the five-consecutive-failure rule before asking Anthony.
12. Commit and push /Users/anthony/Projects/ai-usage-dashboard to https://github.com/lovelaceaml-hub/ai-usage-dashboard.git after confirming the remote is private. A push never deploys; this app is local only.
13. Commit this plan file, the run tree, and the /Users/anthony/Projects/README.md row (add Lane Planner to the AI Usage Dashboard row's links) in the Projects repo, leaving the pre-existing dirty files alone.
14. Regenerate the lane board with `node /Users/anthony/.claude/scripts/lane-board.mjs /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/board/lane-board.html` and publish it with the Artifact tool.
15. Write the completion report, leading with the live link http://127.0.0.1:8990/lane-planner.

## Order and runner facts

Runner: coordinator. One Fable chat launches every lane in the background, reads each result, and runs the integration lane itself.

Launch order: Lanes 0, 1, 2, 3, and 4 launch together in one message. Lane 5 runs last, after every other lane has landed or is recorded as blocked with a stated reason.

Worktrees: the coordinator creates each one from inside /Users/anthony/Projects/ai-usage-dashboard, at the recorded baseline:

```bash
git worktree add /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L<N> \
  -b lane/2026-09-05-lane-planner/L<N> \
  95c6f9a03150211787679568affc102cbde26735
```

Lane 0 gets no worktree because it is read-only. Lane 5 works on main in the real repository as the single writer.

The agy command for Lanes 1 through 4, taken from /Users/anthony/.claude/skills/codex-dispatch/SKILL.md under "Spill rule", run from inside that lane's own worktree:

```bash
cd "/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L<N>" && agy \
  --print "$(cat "/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/orders/L<N>.md")" \
  --mode accept-edits \
  --sandbox \
  --model gemini-3.8-flash-high \
  --effort high \
  --print-timeout 45m \
  --disable-slash-commands \
  --output-format text
```

The coordinator compiles each lane's work order (its lane block from this plan plus the execution envelope and allowlist) into /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/orders/L<N>.md, a subfolder the coordinator owns. Work orders never go under lanes/, because the board renderer treats every .md file there as a lane record.

Note that `agy` carries none of the `codex exec` isolation flag set, so each lane is bounded only by its allowlist block and by the coordinator's diff-vs-baseline review after the fact. This repository's instruction files are Anthony's own, which is the condition that makes an agy run acceptable here.

Spill chain per lane: Gemini 3.8 Flash (High) first; if Antigravity refuses or is unavailable, a Sonnet 5 · high helper subagent in that same worktree; only if Sonnet 5 also refuses is the lane recorded `blocked` with the reset time read from status.json. Never Opus 5 and never Fable at any rung. Record every spill in that lane's file in the record tree.

Codex is not a rung in this plan's chain: codex primary reads 100 percent and resets Thursday 2026-09-10 at 3:50 PM. The only Codex work in this plan is read-only critique, and it is conditional on that pool dropping below 100 percent.

Lane state vocabulary: planned, running, landed, reviewed, merged, deployed, blocked. Each lane's own `lanes/L<N>.md` front matter is the source of truth for its state; only the coordinator writes INDEX.md.

## Verification (end to end)

```
cd /Users/anthony/Projects/ai-usage-dashboard
npm test
for f in collector/lib/*.js collector/*.js dashboard/*.js dashboard/lane-planner/*.js tests/*.test.js; do node --check "$f" || exit 1; done
sqlite3 data/usage.db 'PRAGMA quick_check;'
grep -rn $'\xe2\x80\x94\|\xe2\x80\x93' dashboard/lane-planner collector/lib/lane-planner-api.js docs/USER-MANUAL.md README.md ; echo "dash check exit $? (1 means clean)"
launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8990/lane-planner
node /Users/anthony/.claude/scripts/lane-board.mjs --check
```

Expected: `npm test` green (299 tests passed at planning time, plus this plan's new tests), every `node --check` silent, `PRAGMA quick_check` returns ok, the dash check reports exit 1 (grep found nothing, which is clean), the curl returns 200, and the board self-test passes.

## Model, effort, agent, and reviewer block

| Unit | Runtime and model | Effort | Fallback | Agents | Review |
|---|---|---|---|---|---|
| Coordinator | Claude / Fable 5.1 | high | Opus 5 · high | launches every lane, writes INDEX.md | not applicable |
| Lane 0: Attack this plan | Claude / Opus 5, read-only | high | Opus 5 · xhigh | one read-only subagent | none (this lane is the reviewer) |
| Lane 1: Plan generator and catalog | Antigravity / gemini-3.8-flash-high via agy | high | Sonnet 5 · high helper in the same worktree | none | controller: Fable on landing; independent: Opus 5 · high at Lane 5 |
| Lane 2: The page | Antigravity / gemini-3.8-flash-high via agy | high | Sonnet 5 · high helper in the same worktree | none | controller: Fable on landing; independent: Opus 5 · high at Lane 5 with the build-polished-apps gates |
| Lane 3: Server API and fenced Write | Antigravity / gemini-3.8-flash-high via agy | high | Sonnet 5 · high helper in the same worktree | none | controller: Fable on landing; independent: Opus 5 · high at Lane 5, security first |
| Lane 4: Documentation | Antigravity / gemini-3.8-flash-high via agy | high | Sonnet 5 · high helper in the same worktree | none | controller: Fable on landing |
| Lane 5: Integration | Claude / Fable 5.1 | high | Opus 5 · high | one Opus 5 read-only reviewer subagent | controller: Opus 5 · high completion review; independent: gpt-5.6-terra · high · read-only only if codex primary is below 100 percent |
| Hygiene (all lanes) | Antigravity / gemini-3.8-flash-low | low | Haiku 4.5 · low | not applicable | not a review |

Effort rungs by runtime card: Claude Code offers low, medium, high, xhigh, and max. Codex offers low, medium, high, and xhigh. Antigravity offers low, medium, and high only, so an xhigh or max request there means staying at high effort and stepping up to Gemini 3.1 Pro instead.

Why these choices, in plain words: the build work goes to Gemini because Codex's pool is full until Thursday and Anthony chose not to wait. Claude's scarce weekly pool is spent only on what he wants it spent on: attacking the plan, reading each diff, and the final review. Opus 5 grades the finished work because this is a page he will actually use, on his phone, that writes files.

## Kickoff (copy-paste into a fresh chat)

```
Run the Lane Planner plan in parallel at /Users/anthony/Projects/docs/PLAN-lane-planner.md

Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log) and /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md
Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md
```

The receiving chat is the coordinator and runs on Fable. Before any lane launches it does four things: create the record tree with `bash /Users/anthony/.claude/scripts/new-run-tree.sh /Users/anthony/Projects/docs 2026-09-05-lane-planner /Users/anthony/Projects/docs/PLAN-lane-planner.md`; confirm /Users/anthony/Projects/ai-usage-dashboard is clean and on main; record the baseline 95c6f9a03150211787679568affc102cbde26735 in this plan's Build log; and create the four worktrees with the git command in Order and runner facts. Then it launches Lanes 0, 1, 2, 3, and 4 together in one message and runs Lane 5 last. No added line anywhere, in this plan, in the record tree, or in the code, may contain an em dash or an en dash.

## Follow-up lanes (accepted findings, not yet started)

Anthony accepted the plan as shipped on 2026-09-05 with these five completion-review findings recorded as follow-up lanes. Each is one bounded unit for a fresh chat; none blocks the live page.

- F1 (medium): saved layouts drop empty slots, so Save then Load restores fewer slots than were saved. Persist unassigned slots as lanes with modelId null and recreate them on load. Owner files: dashboard/lane-planner/app.js, tests/lane-planner-page.test.js.
- F2 (medium): keyboard focus drops to body when the action removes the focused control (Keep anyway, slot remove). Fall back to the nearest surviving focus key. Owner: app.js, page test.
- F3 (medium): update mode replaces hand-written fallback segments, other-runtime rows, and the Agents line with placeholders because the layout schema carries no fallback or agents data. Carry per-lane fallback and agents in the layout, or preserve those lines byte for byte when the layout has no value. Owner: dashboard/lane-planner/generator.js, app.js, their tests.
- F4 (low): slot remove button and the hygiene input are under the 32 px target at 375 px. Extend the sizing rules. Owner: style.css.
- F5 (low): in update mode, owned paths typed for an existing lane are ignored by design; disable or annotate the field. Owner: app.js.

Also open, Anthony's standing decisions: the agy skip-permissions flag for future Gemini lanes; a shared write token; deny-list membership; the Opus-in-critic warning. See docs/runs/2026-09-05-lane-planner/decisions/2026-09-05T22-45Z-open-decisions-for-anthony.md.

## Decisions log

Grill-stage record from the 2026-09-05 interview. Nothing Anthony decided was overruled.

- 2026-09-05: Pushback one, the update rule. The coordinator argued that rewriting an existing plan file risks destroying hand written work orders. Anthony's choice: the page rewrites only the setup line block under each `### Lane N:` header, keeps every other line byte for byte, appends new lanes with a stub, and flags but never deletes a lane that is missing from the layout. Recorded as decision 3.
- 2026-09-05: Pushback two, writing files from the phone. The coordinator argued that a write endpoint reachable over Tailscale is a real risk. Anthony's choice: keep phone write, fence it. Paths are restricted to /Users/anthony/Projects/docs/ and /Users/anthony/Projects/<one folder>/docs/ after realpath resolution, existing files need confirm plus a matching sha256, and the record tree script is only ever spawned with a validated argv array. Recorded as decision 8.
- 2026-09-05: Accepted gap, the Sol critique. Codex primary is at 100 percent until Thursday 2026-09-10 at 3:50 PM, so the Sol read-only runner cannot run at launch. Resolution: Lane 0 is the Opus 5 attacker, which is required for user-facing work anyway; the Sol brief is written to research/sol-brief.md; the integration lane runs it only if the pool has headroom by then; otherwise the completion report says plainly that Sol did not run and its findings ship as follow-up lanes. No fixed waiting window is a completion gate.
- 2026-09-05: Builder choice. Gemini 3.8 Flash (High) via agy now, rather than waiting for Luna. Recorded as decision 9.
- 2026-09-05 23:05Z: Anthony's decision on the completion review gate: accept and ship as is, with the five round 5 findings recorded as follow-up lanes F1 to F5 above. Phone check done by Anthony: touch tap and drag work.
- Lane 5 rulings on the 25 Lane 0 objections (research/attack-opus.md), 2026-09-05. Full table with actions: docs/runs/2026-09-05-lane-planner/decisions/2026-09-05T15-58Z-coordinator-interim-rulings-on-lane-0.md.
  - 1 accepted: Lane 2 built against temporary stubs and the merge resolved the imports; verified on main. 2 accepted: root-absolute asset paths and both page routes; verified live. 3 accepted: the dash gate now uses grep -E on new files plus diff-added lines. 4 accepted in part: content type, X-Lane-Planner header, Origin equals Host, and cross-site rejection shipped with tests and verified through Tailscale; a shared config token is left to Anthony. 5 accepted, narrowed: fence deny list shipped (OptimuMedicine, NEW OPTIMUMEDICINE, Finances, Family budget), verified live; membership left to Anthony. 6 accepted: setup block redefined and tested with a prose-line fixture. 7 accepted: header numbers strip the leading L, negative test added. 8 accepted: script runs first, then only newly created lane files get seeded front matter; verified live. 9 accepted: scriptWarnings surfaced. 10 and 22 accepted: mock is opt-in only behind ?mock=1; kept for Lane 2's own verification and never activates on a status code (Lane 5 chose to keep it behind the flag rather than delete it, since the static test pins that it cannot auto-activate). 11 kept as locked: Anthony decides. 12 accepted, simplified: sha256 null when the file does not exist, write renders from the layout. 13 accepted: rollback step 5a added, not needed. 14 accepted: rule diagram palette with the dashboard type stack. 15, 16, 17, 18 accepted and shipped in Lane 3. 19 rejected: absolute local paths are correct for this local-only app. 20 accepted, applied by Lane 4. 21 accepted: titleDiffers report category. 23 accepted in part: reset times read from status.json; the objection's weekday was wrong. 24 accepted: 413 shipped; the verification loop is guarded. 25 accepted: missing-critic fires on no critic lane; integration dependsOn is every other lane.
  - Follow-up lanes for Anthony's three decisions (shared write token, deny list membership, Opus-in-critic warning) are not started.

## Build log

Baselines recorded at planning time, 2026-09-05:

| Repo | Path | Branch | Baseline HEAD | State |
|---|---|---|---|---|
| ai-usage-dashboard | /Users/anthony/Projects/ai-usage-dashboard | main | 95c6f9a03150211787679568affc102cbde26735 | clean |
| projects-index | /Users/anthony/Projects | main | 3f6c62505597e5e983acc9a723a0deafc0e912bd | dirty with pre-existing unrelated changes: docs/orchestrator-ledger.csv modified; docs/daily-briefs/2026-09-01.md, 2026-09-02.md, 2026-09-03.md, and 2026-09-04.md untracked. Leave all five alone. |

Entries, newest last:

- 2026-09-05: plan written; no implementation started. Anthony chose Parallel mode (coordinator runner) at the end of the planning session; implementation begins only in the fresh chat that receives the Kickoff block. The record tree has not been created yet; the kickoff chat creates it. Baselines above are provisional and the coordinator confirms them against HEAD immediately before the first worktree is created.
- 2026-09-05 15:33Z: coordinator chat (Fable 5.1) received the Kickoff block. Baseline confirmed immediately before the first worktree was created: /Users/anthony/Projects/ai-usage-dashboard is clean on main at 95c6f9a03150211787679568affc102cbde26735 (matches the table above). /Users/anthony/Projects is at 3f6c62505597e5e983acc9a723a0deafc0e912bd with the same five pre-existing dirty files plus this plan file untracked; all five left alone. Record tree created at /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/. Worktrees L1 to L4 created at /Users/anthony/.claude/worktrees/2026-09-05-lane-planner/ on branches lane/2026-09-05-lane-planner/L1 to L4. Pool preflight from status.json (generated 15:32Z, all providers ok, none stale): antigravity gemini_bucket 0 percent, gemini_weekly_bucket 17 percent; claude five_hour 21 percent, seven_day 16 percent; codex primary 100 percent, now reading reset Mon 3:18 PM (earlier than the Thu 2026-09-10 3:50 PM recorded at planning time, still full). Sol critique therefore stays blocked; Lane 0 runs as the Opus 5 attacker. Lanes 0 to 4 launch together next.
- 2026-09-05 16:00Z: Lane 4 landed and passed the Fable review on landing (five doc files, no findings). Lane 0 landed with 25 objections (research/attack-opus.md). Interim coordinator rulings are at docs/runs/2026-09-05-lane-planner/decisions/2026-09-05T15-58Z-coordinator-interim-rulings-on-lane-0.md and addenda went to Lanes 1 to 3 while they were still running. Deviation from the plan: Lanes 1 to 4 run on Sonnet 5 helpers, not Gemini via agy, because agy's headless mode auto-denied its first tool call and the only fixes are a standing permission setting or its skip-permissions flag, both Anthony's call; the plan's declared spill chain was applied (see logs/2026-09-05T15-41Z-coordinator-spill-to-sonnet.md). Lane board: https://claude.ai/code/artifact/608d6dd3-5dd6-415f-bf17-969ab55fc3ce
- 2026-09-05 17:14Z: Lanes 1 and 3 landed and passed the Fable review on landing (Lane 1 after two small seed and kickoff corrections; Lane 3 with no blocking findings, Origin check through Tailscale deferred to the walkthrough). Lane 2 landed; its compiled order carried a truncated Settled interfaces excerpt (coordinator defect, see logs/2026-09-05T17-14Z-L2-landed-order-truncation.md), so it was resumed to reconcile the API client and kickoff call against the real interface text before review. Lane 5 starts once Lane 2 is reviewed.
- 2026-09-05 17:50Z: Lane 5 in progress. All four lanes merged into main (no conflicts), suite 369 green after three Lane 3 tests were flipped from pre-merge to post-merge assertions, collector restarted, page live at http://127.0.0.1:8990/lane-planner and through Tailscale, desktop walkthrough passed with two page bugs fixed on main (preset loader, dialog overflow). Details: docs/runs/2026-09-05-lane-planner/logs/2026-09-05T17-50Z-L5-merge-verify-deploy-walkthrough.md. Remaining: 375 px pass, hygiene sweep, Opus 5 completion review, rulings, commits, board, report.
- 2026-09-05 18:30Z: Opus 5 completion review round 1: CHANGES_REQUIRED, 12 findings (3 high, 5 medium, 4 low), all accepted; see docs/runs/2026-09-05-lane-planner/logs/2026-09-05T18-30Z-L5-completion-review-round-1.md. Terra independent review not run (codex primary 100 percent). Corrections dispatched to Sonnet 5 helpers with disjoint file ownership on main; review will be rerun on the corrected cumulative diff.
- 2026-09-05 19:30Z: Opus 5 completion review round 2: CHANGES_REQUIRED, 13 findings (2 high, 5 medium, 6 low), all accepted; round 1 fixes confirmed by the reviewer. See docs/runs/2026-09-05-lane-planner/logs/2026-09-05T19-30Z-L5-completion-review-round-2.md. Corrections dispatched again with disjoint ownership.
- 2026-09-05 20:30Z: Opus 5 completion review round 3: CHANGES_REQUIRED, 10 findings (3 medium, 7 low), security clean; all accepted. See docs/runs/2026-09-05-lane-planner/logs/2026-09-05T20-30Z-L5-completion-review-round-3.md. Two mechanical fixes applied by the coordinator, the rest dispatched to two helpers.
- 2026-09-05 21:30Z: Opus 5 completion review round 4: CHANGES_REQUIRED, 10 findings (1 high, 4 medium, 5 low), security clean; all accepted. See docs/runs/2026-09-05-lane-planner/logs/2026-09-05T21-30Z-L5-completion-review-round-4.md. Corrections dispatched to two helpers. Round 5 is the last before the five-consecutive rule asks Anthony.
- 2026-09-05 22:45Z: Opus 5 completion review round 5: CHANGES_REQUIRED, 5 findings (3 medium, 2 low), security clean. Fifth consecutive unsuccessful result, so the gate is paused for Anthony's decision (docs/runs/2026-09-05-lane-planner/decisions/2026-09-05T22-45Z-open-decisions-for-anthony.md). Interim local commits: ai-usage-dashboard e1dec03, Projects 2182d9f; nothing pushed. The page is live and deployed; completion is not claimed.
- 2026-09-05 23:05Z: Anthony chose to accept and ship as is (follow-up lanes F1 to F5 recorded above) and confirmed the phone tap and drag check. Lane 5 finalizes: commits in both repos, push of the dashboard repo to the private remote, board republish, completion report. Review trailer for the record: controller Fable 5.1 on every lane plus Opus 5 completion review, five rounds, final verdict CHANGES_REQUIRED accepted by Anthony with findings recorded; not a clean final pass.
