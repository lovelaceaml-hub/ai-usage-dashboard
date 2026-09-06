# Lane Planner Follow-ups

Close the five findings Anthony accepted on 2026-09-05 (F1 to F5), make the Lane Planner emit each lane's work order so no coordinator compiles orders by hand again, replace the page's native prompt and confirm dialogs, and give the coordinator two small tools (a record-tree CLI and a heading-aware order compiler) plus the review-brief rules that cut the Lane Planner run from five review rounds to one or two. The page stays live throughout at http://127.0.0.1:8990/lane-planner and https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/lane-planner.

## Context

Source of every item: the Lane Planner run, /Users/anthony/Projects/docs/PLAN-lane-planner.md (its Follow-up lanes section and Build log) and the run tree /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/ (five completion review rounds under logs/, open decisions under decisions/2026-09-05T22-45Z-open-decisions-for-anthony.md).

What already exists and is reused: the Lane Planner page, modules, server API, and tests in /Users/anthony/Projects/ai-usage-dashboard (429 tests green at baseline); /Users/anthony/.claude/scripts/new-run-tree.sh and lane-board.mjs; the steps skill at /Users/anthony/.claude/skills/steps/ and the codex-dispatch skill's compile-order.mjs (Codex-role specific, reused as a reference, not modified).

## Decisions locked

1. Builder: Gemini 3.8 Flash (High) through agy, only if Anthony has answered the agy permissions question (open decision 2) before kickoff. If he has not, every build lane starts directly on its Sonnet 5 · high fallback without attempting agy, because agy's headless mode auto-denies tools (see the memory note and the 2026-09-05 spill log).
2. Landing review: every lane gets a Sonnet 5 · high read-only review with the full reviewer rubric on landing, not only the coordinator's read. Accepted findings are corrected in that lane's worktree before merge.
3. Completion review: Opus 5 · high with the "material" definition in the brief from round one (a defect that would corrupt or lose a file, expose data, mislead the user into a wrong write, break a documented journey, or fail an accessibility or contrast requirement on a journey the user takes). Non-material notes are listed, not counted.
4. Tests: every helper writes behavior tests (render the module, call the function, drive the DOM in jsdom-free plain node where possible, or assert on server responses), not source-text regexes, for anything it changes. Existing regex tests may stay.
5. Layout schema gains two optional per-lane fields, `fallback` and `agents`, so update mode never overwrites hand-written fallback or Agents lines with placeholders (F3). When a field is absent the patcher preserves the file's existing line byte for byte.
6. The write route also writes one work order per lane to `<runTree>/orders/L<N>.md`, compiled by the generator from the lane block plus the execution envelope, so the kickoff chat never compiles orders by hand.
7. Native window.prompt, confirm, and alert are replaced by in-page dialogs (accessible, drivable by automation, better on the phone).
8. Two coordinator tools ship in the claude-config repo: `lane-record.mjs` (set lane state, append a log event, regenerate the board) and `compile-lane-orders.mjs` (heading-aware, fence-aware splitter that writes orders/L<N>.md from any plan file).
9. Runner: coordinator. One Fable chat launches every lane, reads results, runs integration.
10. Codex is not a rung: primary is full until Mon 2026-09-07 3:18 PM. Sol and Terra critiques run only if a fresh read of status.json shows codex primary below 100 percent.

Defaulted and immaterial: plan id 2026-09-06-lane-planner-followups; record tree at /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/; worktrees under /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/ for the dashboard lanes; the two ~/.claude repos are edited in place by a single writer each because their live paths are read by hooks and skills.

## Settled interfaces

### Layout schema additions (Lane 1 emits, Lane 2 consumes)

```json
{ "id": "L1", "role": "writer", "title": "...", "modelId": "gemini-3.8-flash", "effort": "high",
  "fallback": { "modelId": "sonnet-5", "effort": "high" },
  "agents": "none",
  "reviewer": { "modelId": "sonnet-5", "effort": "high" } }
```

`fallback` is an object or null; `agents` is a string or null. Empty slots are persisted in saved layouts as `{ "id": null, "role": "writer", "modelId": null }` entries (F1) and recreated as empty slots on load.

### Generator (Lane 2)

- `setupBlockLines(lane, layout)` emits `Setup: <model> · <effort> (fallback: <fb model> · <fb effort>) · Lane: <runtime> · Review: <tier>` when `fallback` is present, else the current form; the runtime rows show the fallback the same way; `Agents: <agents>` when present, else `Agents: none`.
- `renderLanesPatch`: for a matched lane, when the layout lane has no `fallback`, the file's existing `Setup:` fallback segment and runtime rows are preserved byte for byte; when it has no `agents`, the file's `Agents:` line is preserved. Report gains nothing new.
- New export `renderWorkOrder(layout, lane, planPath, runTreePath)` returning Markdown: a preamble (where you are, hard rules including the no-dash rule, required completion output), the lane block exactly as `renderNewPlan` would emit it, the allowlist block, and the execution envelope lines with absolute paths. Deterministic, no timestamps.

### Server (Lane 3)

- `handleWrite` calls `generator.renderWorkOrder` for every lane when the export exists (guarded with typeof so an older generator still works), writes `<runTreePath>/orders/L<N>.md` atomically, and lists those paths in `written`. Orders are coordinator-owned and are overwritten on every write.
- No new routes.

### Page dialogs (Lane 1)

- `dialogs.js` (new file under dashboard/lane-planner/) exports `promptDialog({ title, label, pattern, help })`, `confirmDialog({ title, message, confirmLabel })`, and `alertDialog({ title, message })`, each returning a Promise, built on a `<dialog>` element with focus trap, Escape to cancel, and aria-labelledby. app.js uses them everywhere window.prompt, window.confirm, or window.alert were used.

### Coordinator tools (Lane 4, claude-config repo)

- `/Users/anthony/.claude/scripts/lane-record.mjs <run-tree> set <lane-id> key=value [key=value ...]` rewrites only the named front matter keys in lanes/<id>.md, bumps `updated`, mirrors the same keys into the INDEX.md table row and comment line, and exits 1 on an unknown lane or a state outside the vocabulary.
- `/Users/anthony/.claude/scripts/lane-record.mjs <run-tree> log <lane-id> "<title>" [--body-file <path>]` writes `logs/<UTC stamp>-<lane-id>-<slug>.md`.
- `/Users/anthony/.claude/scripts/lane-record.mjs <run-tree> board [<out.html>]` runs lane-board.mjs and prints the output path.
- `/Users/anthony/.claude/scripts/compile-lane-orders.mjs <plan-path> <run-tree>` splits the plan by heading structure (level 2 and 3 headings, fenced blocks ignored), and writes `orders/L<N>.md` per `### Lane N:` header with the same preamble shape as the generator's renderWorkOrder plus the plan's Decisions locked and Settled interfaces sections in full. Never truncates on a heading-like string inside prose or fences. Prints the list of written files.
- Both scripts have `--check` self-tests against fixtures under /Users/anthony/.claude/scripts/fixtures/.

### Skill text (Lane 5, claude-skills repo)

- steps/SKILL.md reviewer contract gains the "material" definition and the behavior-test rule; the Finishing a section list adds the Sonnet 5 landing review; references/parallel.md names lane-record.mjs and compile-lane-orders.mjs where the coordinator duties are described; codex-dispatch/SKILL.md's Spill rule notes the agy headless permission fact and the decision gate.

## Lanes

Runner: coordinator

### Lane 0: Attack this plan

Setup: Opus 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: none
  Claude: Opus 5 · high (fallback: Opus 5 · xhigh)
  Codex: gpt-5.6-sol · high (read-only critique, only if codex primary is below 100 percent)
  Antigravity: not used for this lane
Worktree: none (read-only)
Depends on: none
Agents: one read-only Opus 5 subagent
Reviewers: controller=none (this lane is the reviewer); independent=none
Hygiene: none (read-only critic lane)

#### Execution envelope
- Project / unit: Lane Planner Follow-ups: Lane 0: Attack this plan
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md, /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/logs/2026-09-05T22-45Z-L5-completion-review-round-5-gate-paused.md
- In scope: one file, /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/research/attack-opus.md
- Protected / out of scope: every repository file, git state, every other lane's files
- Acceptance: severity-ranked objections with evidence, each naming a plan line, decision, interface, or file; fewer than 5 only with a plain statement of what was checked; approval is not an allowed output
- Verify: the reviewer reads its output back
- Completion output: the objection list
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/lanes/L0.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Work order: read the plan in full; attack the schema additions, the byte-for-byte preservation rule, the orders-at-write-time design, the dialog replacement, the two CLI contracts, and the lane split for hidden shared files; write the objections. Lane 6 rules on each.

### Lane 1: Page fixes and dialogs

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller + independent
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Mon 2026-09-07 3:18 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1
Depends on: none (builds against the Settled interfaces)
Agents: none (a Sonnet 5 · high helper subagent in the same worktree is the declared spill target, used directly if the agy permissions decision is unanswered)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=Claude/Opus 5 · high at Lane 6
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1/dashboard/lane-planner/app.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1/dashboard/lane-planner/index.html
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1/dashboard/lane-planner/style.css
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1/dashboard/lane-planner/dialogs.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1/tests/lane-planner-page.test.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1/tests/lane-planner-dialogs.test.js
```

#### Execution envelope
- Project / unit: Lane Planner Follow-ups: Lane 1: Page fixes and dialogs
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
- In scope: only the allowlisted files
- Protected / out of scope: catalog.js, rules.js, generator.js (Lane 2), collector/ (Lane 3), docs/, data/, every other dashboard file
- Acceptance: F1, F2, F4, F5 closed with behavior tests; every native prompt, confirm, and alert replaced by dialogs.js; the two new per-lane fields (fallback model and effort, agents) editable on writer, critic, and researcher slots and carried into the layout; page test and dialogs test pass; a 375 px and keyboard walkthrough passes with focus preserved after Keep anyway and slot remove
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L1 && node --check dashboard/lane-planner/app.js dashboard/lane-planner/dialogs.js && node --test tests/lane-planner-page.test.js tests/lane-planner-dialogs.test.js`, plus a browser walkthrough with `?mock=1` at desktop and 375 px
- Completion output: files changed, test output, walkthrough evidence, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/lanes/L1.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Work order:
1. F1: persist empty slots in saved layouts per the schema and recreate them on load; a behavior test saves the preset shape and loads it back to the same counts.
2. F2: restoreFocus falls back to the nearest surviving ancestor key; tests for Keep anyway and slot remove.
3. F4: .lp-slot__remove and every text input inside .lp-integration get the 32 px minimum.
4. F5: in update mode, the Owned paths field of a slot matched to an existing file lane is disabled with a hint that allowlist blocks are preserved.
5. Add Fallback (model picker limited to the catalog, effort limited to that model) and Agents (text) controls per filled slot; buildLayout emits `fallback` and `agents`; leave them absent when empty.
6. dialogs.js per the Settled interfaces; replace every window.prompt, confirm, and alert; the static test asserts none remain.
7. Behavior tests, not regex, for everything above where plain node can exercise it; keep the existing static test.

### Lane 2: Generator fields and work orders

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Mon 2026-09-07 3:18 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L2
Depends on: none
Agents: none (Sonnet 5 · high helper is the declared spill target)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=Claude/Opus 5 · high at Lane 6
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L2/dashboard/lane-planner/generator.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L2/dashboard/lane-planner/catalog.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L2/tests/lane-planner-generator.test.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L2/tests/fixtures/lane-planner/
```

#### Execution envelope
- Project / unit: Lane Planner Follow-ups: Lane 2: Generator fields and work orders
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/generator.js
- In scope: only the allowlisted files
- Protected / out of scope: app.js, index.html, style.css, rules.js, collector/, docs/
- Acceptance: F3 closed (fallback and agents emitted when present, preserved byte for byte when absent, with fixture-backed tests against the real /Users/anthony/Projects/docs/PLAN-lane-planner.md copied into fixtures); renderWorkOrder exported and deterministic; catalog PRESETS carry a fallback for each writer; generator tests pass
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L2 && node --check dashboard/lane-planner/generator.js dashboard/lane-planner/catalog.js && node --test tests/lane-planner-generator.test.js`
- Completion output: files changed, test output, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/lanes/L2.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Work order:
1. setupBlockLines and renderLanesPatch per the Settled interfaces; an update preview of the real Lane Planner plan with a layout that omits fallback and agents must produce an empty diff for Lane 0's Setup, runtime, and Agents lines.
2. renderWorkOrder per the Settled interfaces, with a test that renders an order for a fixture layout and asserts the preamble, the lane block, the allowlist, and the envelope paths, and that no em dash or en dash appears.
3. PRESETS: each writer carries fallback sonnet-5 · high; the critic and integration carry none.

### Lane 3: Orders at write time

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller + independent
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Mon 2026-09-07 3:18 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L3
Depends on: none (uses a fake generator in tests; Lane 6 verifies with the real one)
Agents: none (Sonnet 5 · high helper is the declared spill target)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=Claude/Opus 5 · high at Lane 6, security first
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L3/collector/lib/lane-planner-api.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L3/tests/lane-planner-api.test.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L3/docs/USER-MANUAL.md
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L3/docs/HANDOFF.md
```

#### Execution envelope
- Project / unit: Lane Planner Follow-ups: Lane 3: Orders at write time
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/collector/lib/lane-planner-api.js
- In scope: only the allowlisted files; in the two docs, only a new sentence about orders/ and a new newest-first handoff entry
- Protected / out of scope: http-server.js, dashboard/, every guard and fence rule as it stands (no loosening), data/
- Acceptance: orders/L<N>.md written for every lane on every write, inside the fenced run tree, atomically, listed in written; a generator without renderWorkOrder still writes the plan (no orders, no error); tests prove both; the full suite passes
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L3 && node --check collector/lib/lane-planner-api.js && node --test tests/lane-planner-api.test.js && npm test`
- Completion output: files changed, test output, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/lanes/L3.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Work order: implement per the Settled interfaces with a fake generator exposing renderWorkOrder in tests; add the docs sentences; do not touch any guard.

### Lane 4: Coordinator tools

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable, codex primary at 100 percent until Mon 2026-09-07 3:18 PM)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: shared, single writer (/Users/anthony/.claude on main, claude-config repo; pre-existing dirty settings.json and scheduled-tasks/ left alone)
Depends on: none
Agents: none (Sonnet 5 · high helper is the declared spill target)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=none
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/scripts/lane-record.mjs
/Users/anthony/.claude/scripts/compile-lane-orders.mjs
/Users/anthony/.claude/scripts/fixtures/lane-record/
/Users/anthony/.claude/scripts/fixtures/compile-lane-orders/
```

#### Execution envelope
- Project / unit: Lane Planner Follow-ups: Lane 4: Coordinator tools
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md, /Users/anthony/.claude/scripts/lane-board.mjs
- In scope: only the allowlisted paths
- Protected / out of scope: new-run-tree.sh, lane-board.mjs, every skill, settings.json, hooks, every other file in ~/.claude
- Acceptance: both scripts implement the Settled interfaces; `node /Users/anthony/.claude/scripts/lane-record.mjs --check` and `node /Users/anthony/.claude/scripts/compile-lane-orders.mjs --check` pass against fixtures; compile-lane-orders run on a copy of /Users/anthony/Projects/docs/PLAN-lane-planner.md produces six orders whose Settled interfaces section is complete (the 2026-09-05 truncation cannot recur)
- Verify: the two --check commands, then the real-plan run into a temp dir
- Completion output: files changed, check output, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/lanes/L4.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Work order: zero-dependency Node ES modules, bash 3.2 friendly invocations, absolute paths only, no em dash or en dash in any file.

### Lane 5: Skill rules

Setup: Sonnet 5 · high (fallback: Opus 5 · high) · Lane: Claude · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-terra · high (unavailable, codex primary at 100 percent)
  Antigravity: gemini-3.8-flash-high · high (alternate)
Worktree: shared, single writer (/Users/anthony/.claude/skills on main, claude-skills repo; pre-existing dirty anthony-projects-map and optimumedicine-billing SKILL.md files left alone)
Depends on: none (names the Lane 4 script paths from the Settled interfaces)
Agents: none
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none
Hygiene: Haiku 4.5 · low link sweep before review

```allowlist
/Users/anthony/.claude/skills/steps/SKILL.md
/Users/anthony/.claude/skills/steps/references/parallel.md
/Users/anthony/.claude/skills/codex-dispatch/SKILL.md
```

#### Execution envelope
- Project / unit: Lane Planner Follow-ups: Lane 5: Skill rules
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md, /Users/anthony/.claude/skills/steps/SKILL.md
- In scope: only the three allowlisted files, and only the additions named in the Settled interfaces
- Protected / out of scope: every other skill, the policy files under /Users/anthony/.claude/policy/, generated adapter files
- Acceptance: the reviewer contract carries the material definition and the behavior-test rule; the section-finishing list carries the Sonnet 5 landing review; parallel.md names both Lane 4 scripts; codex-dispatch's Spill rule records the agy headless fact and the decision gate; no em dash or en dash added; `bash /Users/anthony/.claude/scripts/audit-ai-system.sh` still passes (it checks the rendered adapters)
- Verify: `git -C /Users/anthony/.claude/skills diff -U0 -- steps/SKILL.md steps/references/parallel.md codex-dispatch/SKILL.md | grep -E '^\+[^+]' | grep -c -P '[\x{2014}\x{2013}]'` prints 0; the audit script
- Completion output: files changed, the added paragraphs, verification output
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/lanes/L5.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Work order: smallest correct additions, no restating of shared policy, plain language.

### Lane 6: Integration

Setup: Fable 5.1 · high (fallback: Opus 5 · high) · Lane: Claude · Review: controller + independent
  Claude: Fable 5.1 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-sol · high (read-only critique only if codex primary is below 100 percent)
  Antigravity: not used for this lane
Worktree: shared, single writer (/Users/anthony/Projects/ai-usage-dashboard on main; ~/.claude and ~/.claude/skills already on main)
Depends on: L0, L1, L2, L3, L4, L5
Agents: none for the merge; Sonnet 5 · high helpers for correction rounds; one Opus 5 · high read-only reviewer subagent for the completion review
Reviewers: controller=Claude/Opus 5 · high completion review with the material definition; independent=Codex/gpt-5.6-terra · high read-only only if codex primary is below 100 percent, otherwise recorded as not run
Hygiene: Haiku 4.5 · low sweep before the completion review

#### Execution envelope
- Project / unit: Lane Planner Follow-ups: Lane 6: Integration
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md, /Users/anthony/.claude/skills/steps/references/parallel.md
- In scope: merging L1, L2, L3 into dashboard main; verifying L4 and L5 in place; the full verification; collector restart; a real-server walkthrough including a write that produces orders/; the completion review (five-round rule, with the material definition); Lane 0 rulings; commits and pushes (dashboard and claude-config to their private remotes; claude-skills commit, push if its remote is configured); board republish; completion report
- Protected / out of scope: pre-existing dirty files in all four repos; guards and fence rules; data/usage.db
- Acceptance: all lanes merged or verified in place; suite green; page live; orders/ appears in a real write; every Lane 0 objection ruled; completion review passed or Anthony's decision recorded; repos committed and pushed
- Verify: `cd /Users/anthony/Projects/ai-usage-dashboard && npm test`; `node --check` over collector/lib/*.js dashboard/lane-planner/*.js tests/*.test.js; `sqlite3 data/usage.db 'PRAGMA quick_check;'`; dash check with grep -E on new files and diff-added lines; `launchctl kickstart -k gui/$(id -u)/com.anthony.ai-usage-collector` then curl 200 on /lane-planner; the two --check scripts; `node /Users/anthony/.claude/scripts/lane-board.mjs --check`
- Completion output: completion report leading with the live link
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/lanes/L6.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Work order, in order: preflight baselines; merge L1, L2, L3 (disjoint paths, no conflicts expected); verification; restart; walkthrough (new-plan write into /Users/anthony/Projects/docs with a throwaway id, confirm orders/ exists, delete the throwaway); hygiene; completion review; rulings; corrections and retries under the five-round rule; commits and pushes; board; report.

## Order and runner facts

Runner: coordinator. Launch order: Lanes 0 to 5 together in one message; Lane 6 last. Gate before launch: read decisions/2026-09-05T22-45Z-open-decisions-for-anthony.md item 2 (agy permissions). If unanswered, Lanes 1 to 4 start directly on Sonnet 5 · high helpers, recorded as the declared spill in each lane file, without attempting agy.

Worktrees for L1 to L3, created from /Users/anthony/Projects/ai-usage-dashboard at the recorded baseline:

```bash
git worktree add /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-followups/L<N> \
  -b lane/2026-09-06-lane-planner-followups/L<N> \
  a3bb7ff
```

L4 and L5 edit their live repos in place as single writers with disjoint files. Detach background processes with plain `nohup ... &` (macOS has no setsid).

Spill chain per build lane: Gemini 3.8 Flash (High) via agy (only when permitted), then Sonnet 5 · high helper in the same worktree, then blocked with the reset time. Never Opus 5 or Fable.

## Verification (end to end)

The Lane 6 Verify list above, run on merged main. Expected: suite green (429 at baseline plus this plan's tests), checks silent, quick_check ok, dash checks clean, curl 200, both --check scripts and the board self-test OK.

## Model, effort, agent, and reviewer block

| Unit | Runtime and model | Effort | Fallback | Agents | Review |
|---|---|---|---|---|---|
| Coordinator | Claude / Fable 5.1 | high | Opus 5 · high | launches every lane, writes INDEX.md | not applicable |
| Lane 0: Attack this plan | Claude / Opus 5, read-only | high | Opus 5 · xhigh | one read-only subagent | none |
| Lane 1: Page fixes and dialogs | Antigravity / gemini-3.8-flash-high via agy, or Sonnet 5 · high directly if agy is not permitted | high | Sonnet 5 · high | none | Sonnet 5 on landing; Opus 5 at Lane 6 |
| Lane 2: Generator fields and work orders | same as Lane 1 | high | Sonnet 5 · high | none | Sonnet 5 on landing; Opus 5 at Lane 6 |
| Lane 3: Orders at write time | same as Lane 1 | high | Sonnet 5 · high | none | Sonnet 5 on landing; Opus 5 at Lane 6, security first |
| Lane 4: Coordinator tools | same as Lane 1 | high | Sonnet 5 · high | none | Sonnet 5 on landing |
| Lane 5: Skill rules | Claude / Sonnet 5 | high | Opus 5 · high | none | Fable on landing |
| Lane 6: Integration | Claude / Fable 5.1 | high | Opus 5 · high | Sonnet 5 correction helpers; one Opus 5 reviewer | Opus 5 completion; Terra only if codex primary is below 100 percent |
| Hygiene (all lanes) | Claude / Haiku 4.5 | low | not applicable | not applicable | not a review |

Why: builds go to Gemini when permitted so Claude's weekly pool (26 percent at planning time) stays for reviews; Sonnet 5 grades each lane on landing because that is what caught nothing early last time; Opus 5 grades the finished work because the page writes files from the phone.

## Kickoff (copy-paste into a fresh chat)

```
Run the Lane Planner Follow-ups plan in parallel at /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md

Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md (including its Build log) and /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/INDEX.md
Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-followups.md
```

Before any lane launches the receiving chat confirms the baselines below against HEAD, creates the three worktrees, reads the agy permissions decision, and launches Lanes 0 to 5 together. No added line anywhere may contain an em dash or an en dash.

## Decisions log

- 2026-09-06: plan drafted by the Lane Planner coordinator chat from the accepted follow-up lanes F1 to F5 and the run's efficiency lessons; Anthony asked for it after reading the suggestions. No interview was needed: every item traces to a recorded finding or a recorded lesson.
- Lane 6 appends its ruling on every Lane 0 objection here.

## Build log

Baselines recorded at planning time, 2026-09-06 00:25 PDT:

| Repo | Path | Branch | Baseline HEAD | State |
|---|---|---|---|---|
| ai-usage-dashboard | /Users/anthony/Projects/ai-usage-dashboard | main | a3bb7ff | clean |
| claude-config | /Users/anthony/.claude | main | f48b53b | dirty with pre-existing unrelated changes: settings.json modified; scheduled-tasks/om-reporting-next-plan/ untracked. Leave both alone. |
| claude-skills | /Users/anthony/.claude/skills | main | b4fdd59 | dirty with pre-existing unrelated changes: anthony-projects-map/SKILL.md and optimumedicine-billing/SKILL.md modified. Leave both alone. |
| projects-index | /Users/anthony/Projects | main | b27218d | dirty with pre-existing unrelated changes: docs/orchestrator-ledger.csv modified; docs/daily-briefs/2026-09-01.md to 2026-09-04.md untracked. Leave all five alone. |

Entries, newest last:

- 2026-09-06: plan written; no implementation started. Record tree created by the planning chat. Baselines above are provisional and the kickoff chat confirms them against HEAD before the first worktree is created.
- 2026-09-06 00:40 PDT: Anthony chose Parallel and, for agy, scoped allow-rules in its settings.json (open decision 2 answered). He then instructed: build an upgrade list with a Haiku and Sonnet research fan-out, decide and implement it without asking him, Fable makes the final decisions, keep working through the night. On that instruction this same coordinator chat runs the plan instead of a fresh chat (recorded deviation from the fresh-chat rule) and the three standing decisions pass to the coordinator: shared write token (decided: not added; the header, Host, Origin, and cross-site guards plus the fence stand, revisit only if a second device ever needs access), deny list membership (decided: keep the four defaults), Opus-in-critic warning (decided: narrow decision 6 so Opus 5 in a critic slot no longer warns; the fan-out rule keeps warning for writer and researcher slots and for Fable anywhere; assigned to Lane 1 and Lane 2 as F6). Baselines confirmed against HEAD at launch: dashboard a3bb7ff clean; claude-config f48b53b and claude-skills b4fdd59 with the recorded pre-existing dirty files. agy allow-rules are not in place yet, so Lanes 1 to 4 start on Sonnet 5 · high helpers per the gate. Research fan-out launched alongside Lane 0.
- 2026-09-06 09:10Z: Lane 0 landed with 16 objections; all ruled (docs/runs/2026-09-06-lane-planner-followups/decisions/2026-09-06T09-10Z-coordinator-rulings-on-lane-0.md) and addenda sent to Lanes 1, 2, 3, and 4. For this run Lanes 1 to 4 execute as Claude / Sonnet 5 · high helpers (the agy gate was unmet at launch); the Setup lines stay as the declared default for future runs. F6 is applied by the coordinator at Lane 6. R2 found agy rules must be global in /Users/anthony/.gemini/antigravity-cli/settings.json with glob scoping (project-level settings are not honored); wave 2 Lane 5 installs them there.
- 2026-09-06 17:55Z: Lane 6 in progress. Landing reviews: L1 three rounds (focus after dialogs, Layouts row focus and the single-click menu race), L2 four rounds (positional row merge, boundary over-capture, extras dropped in the fallback branch), L3 two rounds (lane id path traversal in the orders write, fixed with validation and containment), L4 three rounds (heading scope, id traversal, quoting, atomicity, newline rejection, heading levels), L5 controller read; all ended NO_MATERIAL_FINDINGS. F6 applied by the coordinator (rules.js, 4a2a56e). Merged into dashboard main: L2 (170f676), L3 (f030dd1), L1 (54972cb) with --no-ff; guide line reworded (f66ec12). Verification on main: 489 tests, checks silent, sqlite ok, no dashes on added lines, scripts self-tests 48, 41, 19; collector restarted, all routes 200, guards hold; a real write through the live API produced orders/L0.md to L2.md with the fallback segment rendered and was cleaned up. Interim local commits in claude-config (163ea2d) and claude-skills (e5d024e), nothing pushed yet. Next: hygiene sweep, Opus 5 completion review with the material definition, then commits and pushes and the wave 2 launch.
- 2026-09-06 21:50Z: Opus 5 completion review round 1 returned CHANGES_REQUIRED (8 findings, security clean); all corrected on main by three Sonnet helpers after the usage limit reset; suite 504; collector restarted; round 2 launched. Details: docs/runs/2026-09-06-lane-planner-followups/logs/2026-09-06T21-50Z-L6-round-1-corrections-landed.md.
- 2026-09-06 23:05Z: Opus 5 completion review round 2: CHANGES_REQUIRED, 6 findings (2 high, 2 medium, 2 low), security clean; all accepted and in correction. Details: docs/runs/2026-09-06-lane-planner-followups/logs/2026-09-06T23-05Z-L6-completion-review-round-2.md.
- 2026-09-07 02:30Z: Opus 5 completion review round 3: CHANGES_REQUIRED, 4 findings (1 high that was a stale payload snapshot, 1 medium, 2 low), security clean; all resolved; round 4 launched. Details: docs/runs/2026-09-06-lane-planner-followups/logs/2026-09-07T02-30Z-L6-completion-review-round-3.md.
- 2026-09-07 04:10Z: Opus completion review round 4 returned CHANGES_REQUIRED (five material findings: order compiler marker and skip rule, work orders for critic and integration lanes, write journey focus and live region, HANDOFF retraction, server lane scan). Fourth consecutive unsuccessful result; per Anthony's session instruction the coordinator corrects without asking. Two Sonnet 5 helpers launched in parallel: dashboard repo (findings 2 to 5 plus the test count line) and compile-lane-orders.mjs (finding 1). Record: docs/runs/2026-09-06-lane-planner-followups/logs/2026-09-07T04-10Z-L6-round-4-result.md.
- 2026-09-06 17:32Z (real clock; earlier labels from 18:20Z on ran about twelve hours ahead, see the record tree erratum): round 4 corrections landed (391368b in claude-config, 839f4b1 on main), manual and skill follow-ups committed (0fd76f8, c82d128), payload frozen and Opus round 5 launched alongside the wave 2 completion review.
- 2026-09-06 17:46Z: Opus round 5: CHANGES_REQUIRED, all round 4 findings closed, 2 medium and 2 low new (compiler preamble not role aware, live collector predated the corrections, rule 1 for lanes without an allowlist, preamble parity sentence). Collector restarted at once; the other three go to one Sonnet 5 helper after the wave 2 review lands. Fifth consecutive result: the ask-Anthony rule is suspended by his session instruction and the review is not waived. Record: logs/2026-09-06T17-46Z-L6-round-5-result.md.
- 2026-09-06 18:23Z: round 5 corrections landed (42d7ef3 compiler role aware preamble, 27d23fd rule 1 and In scope line, bef1103 preamble parity), collector restarted at 18:20Z, real write smoke passed and cleaned up, payload frozen (dashboard 27d23fd, config 42d7ef3, skills bef1103) and Opus round 6 launched with the wave 2 round 2 review.
- 2026-09-06 18:37Z: Opus round 6: CHANGES_REQUIRED, 1 high (compiler compiles shared-worktree writer lanes as integration and grants git push and deploy), 1 medium (Hard rules heading glued), 2 low (critic detection, parity sentence); everything else closed, reviewer's own live write passed. Sonnet 5 helper launched in an isolated config worktree. Record: logs/2026-09-06T18-37Z-L6-round-6-result.md.
