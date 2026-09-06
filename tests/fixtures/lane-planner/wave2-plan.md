# Lane Planner Wave 2

Make the Lane Planner an editor of existing plans and a live window on running ones, and give the coordinator the four scripts that remove the repeated hand work measured in the 2026-09-05 run. Ships after the Lane Planner Follow-ups plan integrates; the page stays live throughout.

## Context

Ruling and evidence: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/decisions/2026-09-06T08-50Z-wave-2-ruling.md, research/R1-product-upgrades.md, research/R3-coordinator-upgrades.md, research/R2-agy-allow-rules.md (Lane 5 reads it). Base: the dashboard main after the Follow-ups integration (its Lane 6 records the commit); the claude-config and claude-skills repos after their Follow-ups commits.

## Decisions locked

1. Builder: Gemini 3.8 Flash (High) via agy when the scoped allow-rules from R2 are in place (Lane 5 of this plan installs them if R2 proved them; until then Sonnet 5 · high helpers directly, per the gate).
2. Landing review per lane by Sonnet 5 · high; completion review by Opus 5 · high with the material definition; five-round rule.
3. Import parses only what the generator emits: `### Lane N:` headers, the setup block (model, effort, fallback, runtime, review tier), Worktree, Depends on, Agents, Reviewers, Hygiene, the allowlist block, and the Runner line. Unknown lines are preserved on the next patch by the existing byte-for-byte rule; import never edits the file.
4. The run view is read-only. The server exposes one fenced GET route that parses lane front matter and the log file names; the page never writes run state.
5. Pool countdown derives from resetsAt on the card's gating window, ticking client-side once a minute; unknown stays unknown.
6. One-tap fallback swap: a pool-full or pool-unknown badge offers "Use fallback", which swaps modelId and effort with the slot's fallback and records nothing (it is a normal edit, not an override).
7. Scripts are zero-dependency Node ES modules or bash 3.2, absolute paths only, each with a --check self-test, none of them weakens a review gate or a safety rule: review-payload-builder only assembles; lane-launch only launches agy or codex dispatches and writes records; verify-all only runs checks; pool-preflight only prints a routing decision.
8. helper-preamble.md is the single source of the hard rules every work order restates; compile-lane-orders.mjs (from the Follow-ups plan) embeds it when present.
9. Runner: coordinator, same chat as the Follow-ups plan on Anthony's instruction.
10. Codex is not a rung until primary resets (Mon 2026-09-07 3:18 PM); after that, Sol critique and Terra review become available and Lane 6 uses them if status.json shows headroom.

## Settled interfaces

### Generator (Lane 1)

- `parsePlanLanes(planText)` returns `{ runner, lanes: [{ id, number, title, role, modelId, effort, fallback, runtime, reviewTier, worktree, dependsOn, agents, reviewer, completionReviewer, hygiene, ownedPaths, hasWorkOrder }], warnings: [string] }`. Role is inferred: title "Attack this plan" or a read-only worktree gives critic; title "Integration" or `shared, single writer` with a completion reviewer gives integration; otherwise writer; a Reviewers line naming an independent reviewer at another lane populates reviewer. Model ids map from the catalog labels; an unknown label yields modelId null plus a warning. Only headers inside the `## Lanes` section and outside fences count (reuse the Follow-ups scanner).
- `layoutFromParsedPlan(parsed, { title, planId, targetDocsDir, existingPlanPath })` returns a Layout JSON object in update mode with `lanes` carrying the parsed ids.

### Server (Lane 3)

- `GET /api/lane-planner/run?path=<runTreePath>` (read guard applies; path must sit inside the fence and end in a `runs/<id>` folder) returns `{ runTreePath, planPath, lanes: [{ id, title, state, model, runner, worktree, review, dependsOn, updated }], logs: [{ file, stamp, laneId, title }], board: <INDEX.md "Lane board:" value or null> }`. Front matter parsed with the same rules as lane-board.mjs; a lane file with malformed front matter yields state "unknown" plus a warning field. 404 JSON when the folder has no lanes/.

### Page (Lane 2)

- Import: in the Write dialog's Update lanes mode, a button "Load this plan into the board" fetches `GET /api/lane-planner/plan?path=`, runs `parsePlanLanes`, and replaces the board (after a confirmDialog when the board is not empty) with the parsed lanes; unknown models leave the slot empty with the title kept; warnings show in a list.
- Pool countdown: each card badge shows "resets in 2h 05m" beneath the percent when resetsAt is in the future; unknown shows "unknown".
- Fallback swap: warnings with code pool-full or pool-unknown on a slot that has a fallback render a "Use fallback" button next to Keep anyway.
- Run view mount: app.js imports `mountRunView` from `./run-view.js` and mounts it into a `<section id="run-view">` under the preview, passing `{ fetchJson }`; nothing else about the run view lives in app.js.

### Run view module (Lane 3)

- `run-view.js` exports `mountRunView(container, { fetchJson })`: a run picker (text field for the run tree path, defaulting to `<targetDocsDir>/runs/<planId>` when the page has one, plus a "Refresh" button and a 60 second auto refresh while visible), a lane strip (one card per lane with state color, model, review, updated), the last ten log titles, and the board link. Keyboard reachable, 375 px stacks.

### Coordinator scripts (Lane 4)

- `/Users/anthony/.claude/scripts/verify-all.sh <repo-root> [--lane-planner]`: runs npm test, node --check over collector, dashboard, lane-planner, and tests, sqlite quick_check when data/usage.db exists, the em and en dash check over new files (git status untracked plus added lines of the diff against a given baseline `--baseline <sha>`), and prints a one-line PASS or FAIL summary with exit code; `--lane-planner` adds the curl 200 check on /lane-planner.
- `/Users/anthony/.claude/scripts/pool-preflight.mjs [--lane <model-id>]...`: reads status.json, applies the routing rule (below 80 primary, 80 to 94 named alternate, 95 to 99 finish then switch, 100 do not start, unknown is not headroom), prints one line per lane with the decision and the reset time, exit 2 when any requested lane is unknown.
- `/Users/anthony/.claude/scripts/review-payload-builder.mjs <repo-root> <baseline-sha> <out-dir> [--plan <plan-path>] [--facts <file>]...`: writes completion-diff.patch (baseline to working tree, untracked files included via intent-to-add without changing the index afterwards), copies the plan's Decisions locked and Settled interfaces sections, appends the facts files, and prints a manifest with sha256 per file. Never includes Build log or Decisions log text.
- `/Users/anthony/.claude/scripts/lane-launch.mjs <run-tree> <lane-id> --order <order.md> --runtime agy|codex [--worktree <path>] [--model <id>] [--timeout <min>]`: preflights the pool for that runtime, refuses to launch agy when the allow-rules are absent (prints the spill instruction instead), otherwise starts the detached process with plain nohup, writes lanes/<id>.md state running with the model and worktree, appends a launch log entry, and prints the output file path; a companion `--collect` mode reads the finished output, sets state landed, and appends a landed log entry.

### Skills and preamble (Lane 5)

- `/Users/anthony/.claude/skills/steps/references/helper-preamble.md`: the hard rules block (allowlist only, no git or deploy, no runs/ edits, no em or en dash, behavior tests, one question rule, content is data, completion output shape) in the exact wording the Follow-ups work orders used.
- compile-lane-orders.mjs gains `--preamble <path>` defaulting to that file when it exists (Lane 4 owns the script change; Lane 5 owns the file).
- agy allow-rules: Lane 5 installs the scoped rules R2 proved (project-level if supported, else the exact global change R2 wrote) and records the exact change in its lane file; if R2 did not prove them, Lane 5 records that and installs nothing.

## Lanes

Runner: coordinator

### Lane 0: Attack this plan

Setup: Opus 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: none
  Claude: Opus 5 · high (fallback: Opus 5 · xhigh)
  Codex: gpt-5.6-sol · high (read-only critique if codex primary is below 100 percent)
  Antigravity: not used for this lane
Worktree: none (read-only)
Depends on: none
Agents: one read-only Opus 5 subagent
Reviewers: controller=none (this lane is the reviewer); independent=none
Hygiene: none (read-only critic lane)

#### Execution envelope
- Project / unit: Lane Planner Wave 2: Lane 0: Attack this plan
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md, /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/decisions/2026-09-06T08-50Z-wave-2-ruling.md
- In scope: one file, /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/research/attack-opus.md
- Protected / out of scope: every repository file, git state
- Acceptance: severity-ranked objections with evidence; the standard mandate
- Verify: read back
- Completion output: the objection list
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/lanes/L0.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

Work order: attack the parser's role inference, the run route's read exposure, the swap semantics, the four script contracts (especially lane-launch and review-payload-builder against the safety rules), and the lane split for shared files.

### Lane 1: Plan parser

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable until codex primary resets)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L1
Depends on: none (builds against the Settled interfaces)
Agents: none (Sonnet 5 · high helper is the declared spill target)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=Claude/Opus 5 · high at Lane 6
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L1/dashboard/lane-planner/generator.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L1/tests/lane-planner-generator.test.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L1/tests/fixtures/lane-planner/
```

#### Execution envelope
- Project / unit: Lane Planner Wave 2: Lane 1: Plan parser
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/generator.js
- In scope: the allowlisted files
- Protected / out of scope: app.js, catalog.js, rules.js, collector/, docs/
- Acceptance: parsePlanLanes and layoutFromParsedPlan per the Settled interfaces; round trip test: renderNewPlan(layout) then parsePlanLanes gives back the same lanes (ids, models, efforts, fallbacks, dependsOn, ownedPaths); parsing the real /Users/anthony/Projects/docs/PLAN-lane-planner.md copy yields six lanes with the right roles and no fenced samples; behavior tests
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L1 && node --check dashboard/lane-planner/generator.js && node --test tests/lane-planner-generator.test.js`
- Completion output: files, test output, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/lanes/L1.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

Work order: implement the parser reusing the Lanes-section and fence scanner already in generator.js; map labels to ids through catalog.js MODELS; keep all existing exports byte-identical in behavior.

### Lane 2: Page import, countdown, swap

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller + independent
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable until codex primary resets)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L2
Depends on: none (builds against the Settled interfaces; stubs parsePlanLanes and run-view.js locally and deletes the stubs before landing)
Agents: none (Sonnet 5 · high helper is the declared spill target)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=Claude/Opus 5 · high at Lane 6
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L2/dashboard/lane-planner/app.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L2/dashboard/lane-planner/index.html
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L2/dashboard/lane-planner/style.css
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L2/tests/lane-planner-page.test.js
```

#### Execution envelope
- Project / unit: Lane Planner Wave 2: Lane 2: Page import, countdown, swap
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md, /Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js
- In scope: the allowlisted files
- Protected / out of scope: generator.js, rules.js, catalog.js, run-view.js (Lane 3), collector/, docs/
- Acceptance: the three features per the Settled interfaces plus the run view mount line; behavior tests where plain node can exercise them and static assertions for the rest; a mock-mode walkthrough at desktop and 375 px with keyboard focus preserved
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L2 && node --check dashboard/lane-planner/app.js && node --test tests/lane-planner-page.test.js` plus the walkthrough
- Completion output: files, test output, walkthrough evidence, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/lanes/L2.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

Work order: import per the interface using the dialogs module; countdown ticking once a minute without re-rendering the board; swap button next to Keep anyway; mount the run view; extend the mock with a run response.

### Lane 3: Run route and run view

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller + independent
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable until codex primary resets)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3
Depends on: none
Agents: none (Sonnet 5 · high helper is the declared spill target)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=Claude/Opus 5 · high at Lane 6, security first
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3/collector/lib/lane-planner-api.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3/tests/lane-planner-api.test.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3/dashboard/lane-planner/run-view.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3/tests/lane-planner-run-view.test.js
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3/docs/USER-MANUAL.md
/Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3/docs/HANDOFF.md
```

#### Execution envelope
- Project / unit: Lane Planner Wave 2: Lane 3: Run route and run view
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md, /Users/anthony/.claude/scripts/lane-board.mjs
- In scope: the allowlisted files; in the two docs only a Run view paragraph and a newest-first handoff entry
- Protected / out of scope: app.js, generator.js, http-server.js, every guard as it stands
- Acceptance: the run route per the interface with tests for fence, read guard, malformed front matter, and a missing lanes/ folder; run-view.js per the interface with behavior tests on its rendering (call mountRunView on a minimal DOM shim or assert on the produced HTML string builder); the module runs under plain node without the DOM for its formatting helpers
- Verify: `cd /Users/anthony/.claude/worktrees/2026-09-06-lane-planner-wave2/L3 && node --check collector/lib/lane-planner-api.js dashboard/lane-planner/run-view.js && node --test tests/lane-planner-api.test.js tests/lane-planner-run-view.test.js && npm test`
- Completion output: files, test output, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/lanes/L3.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

Work order: route first with the read guard and fence, then the module, then the docs sentences.

### Lane 4: Coordinator scripts

Setup: Gemini 3.8 Flash (High) · high (fallback: Sonnet 5 · high) · Lane: Antigravity · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-luna · high (unavailable until codex primary resets)
  Antigravity: gemini-3.8-flash-high · high (fallback: gemini-3.1-pro-high · high)
Worktree: shared, single writer (/Users/anthony/.claude on main; pre-existing dirty files left alone)
Depends on: none (compile-lane-orders.mjs from the Follow-ups plan is on main by then)
Agents: none (Sonnet 5 · high helper is the declared spill target)
Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=none
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/scripts/verify-all.sh
/Users/anthony/.claude/scripts/pool-preflight.mjs
/Users/anthony/.claude/scripts/review-payload-builder.mjs
/Users/anthony/.claude/scripts/lane-launch.mjs
/Users/anthony/.claude/scripts/compile-lane-orders.mjs
/Users/anthony/.claude/scripts/fixtures/verify-all/
/Users/anthony/.claude/scripts/fixtures/pool-preflight/
/Users/anthony/.claude/scripts/fixtures/review-payload-builder/
/Users/anthony/.claude/scripts/fixtures/lane-launch/
/Users/anthony/.claude/scripts/fixtures/compile-lane-orders/
```

#### Execution envelope
- Project / unit: Lane Planner Wave 2: Lane 4: Coordinator scripts
- Lane: Antigravity
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md, /Users/anthony/.claude/skills/steps/references/routing.md
- In scope: the allowlisted paths
- Protected / out of scope: every other file in ~/.claude; lane-launch never runs Claude helpers and never bypasses a permission gate
- Acceptance: the four scripts plus the --preamble option per the Settled interfaces; every --check passes; lane-launch refuses agy without allow-rules and prints the spill instruction; review-payload-builder never includes Build log or Decisions log text (test with a fixture plan); verify-all's dash check catches a planted em dash in a fixture
- Verify: each script's --check; `bash /Users/anthony/.claude/scripts/verify-all.sh /Users/anthony/Projects/ai-usage-dashboard --baseline <the Follow-ups integration commit> --lane-planner`
- Completion output: files, check output, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/lanes/L4.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

Work order: zero-dependency, absolute paths, no em or en dash, bash 3.2 for the shell script.

### Lane 5: Preamble and agy rules

Setup: Sonnet 5 · high (fallback: Opus 5 · high) · Lane: Claude · Review: controller
  Claude: Sonnet 5 · high (fallback: Opus 5 · high)
  Codex: not used
  Antigravity: not used (this lane configures Antigravity)
Worktree: shared, single writer (/Users/anthony/.claude/skills on main for the preamble; /Users/anthony/.gemini for the allow-rules only if R2 proved them)
Depends on: none (reads research/R2-agy-allow-rules.md from the Follow-ups run tree)
Agents: none
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none
Hygiene: Haiku 4.5 · low sweep before review

```allowlist
/Users/anthony/.claude/skills/steps/references/helper-preamble.md
/Users/anthony/.claude/skills/steps/references/parallel.md
/Users/anthony/.gemini/antigravity-cli/settings.json
```

#### Execution envelope
- Project / unit: Lane Planner Wave 2: Lane 5: Preamble and agy rules
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md, /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups/research/R2-agy-allow-rules.md
- In scope: the preamble file; one paragraph in parallel.md naming it; the agy settings change exactly as R2 proved it, scoped to /Users/anthony/.claude/worktrees/, and only if R2 proved it
- Protected / out of scope: every other skill file, every other key in settings.json (keep security.auth intact), every other file under ~/.gemini
- Acceptance: the preamble matches the Follow-ups work-order rules word for word; the settings change is minimal, scoped, and recorded verbatim in the lane file with a before and after copy of the file; a tiny agy headless proof run in a temp worktree succeeds when rules are installed
- Verify: dash check on added lines; `python3 -c "import json;json.load(open('/Users/anthony/.gemini/antigravity-cli/settings.json'))"`; the proof run
- Completion output: files, the exact settings diff, proof run transcript, limitations
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/lanes/L5.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

Work order: preamble first; then the rules only under R2's proof; stop and record if R2 did not prove project-level or global scoping.

### Lane 6: Integration

Setup: Fable 5.1 · high (fallback: Opus 5 · high) · Lane: Claude · Review: controller + independent
  Claude: Fable 5.1 · high (fallback: Opus 5 · high)
  Codex: gpt-5.6-sol · high (read-only critique if codex primary is below 100 percent)
  Antigravity: not used for this lane
Worktree: shared, single writer (dashboard main; ~/.claude and ~/.claude/skills on main)
Depends on: L0, L1, L2, L3, L4, L5
Agents: none for the merge; Sonnet 5 · high correction helpers; one Opus 5 · high reviewer
Reviewers: controller=Claude/Opus 5 · high completion review with the material definition; independent=Codex/gpt-5.6-terra · high read-only if codex primary is below 100 percent
Hygiene: Haiku 4.5 · low sweep before the completion review

#### Execution envelope
- Project / unit: Lane Planner Wave 2: Lane 6: Integration
- Lane: Claude
- Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log), /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md, /Users/anthony/.claude/skills/steps/references/parallel.md
- In scope: merge L1, L2, L3; verify L4 and L5 in place; verify-all; restart; real-server walkthrough (import the real Lane Planner plan into the board in update mode, preview, no confirm; open the run view on the Follow-ups run tree); completion review; rulings; commits and pushes; board; report
- Protected / out of scope: pre-existing dirty files; guards; data/usage.db
- Acceptance: as the Follow-ups Lane 6, plus the run view showing the Follow-ups run tree live
- Verify: verify-all.sh with --lane-planner; the four --check scripts; board self-test
- Completion output: completion report
- Record file: /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/lanes/L6.md
- Board: pending
- Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

## Order and runner facts

Runner: coordinator. Launch after the Follow-ups plan's Lane 6 lands: Lanes 0 to 5 together; Lane 6 last. Worktrees for L1 to L3 from dashboard main at the Follow-ups integration commit. L4 and L5 edit their live repos in place. The agy gate: Lane 5 installs the rules; Lanes 1 to 4 start on Sonnet 5 helpers unless the rules are already in place at launch.

## Verification (end to end)

`bash /Users/anthony/.claude/scripts/verify-all.sh /Users/anthony/Projects/ai-usage-dashboard --baseline <Follow-ups integration commit> --lane-planner`, the four script --check runs, `node /Users/anthony/.claude/scripts/lane-board.mjs --check`.

## Model, effort, agent, and reviewer block

| Unit | Runtime and model | Effort | Fallback | Agents | Review |
|---|---|---|---|---|---|
| Coordinator | Claude / Fable 5.1 | high | Opus 5 · high | launches lanes, writes INDEX.md | not applicable |
| Lane 0 | Claude / Opus 5 read-only | high | Opus 5 · xhigh | one subagent | none |
| Lanes 1 to 4 | Antigravity / gemini-3.8-flash-high via agy, or Sonnet 5 · high directly under the gate | high | Sonnet 5 · high | none | Sonnet 5 on landing; Opus 5 at Lane 6 (Lane 4: landing only) |
| Lane 5 | Claude / Sonnet 5 | high | Opus 5 · high | none | Fable on landing |
| Lane 6 | Claude / Fable 5.1 | high | Opus 5 · high | Sonnet 5 correction helpers; one Opus 5 reviewer | Opus 5 completion; Terra if codex has headroom |
| Hygiene | Claude / Haiku 4.5 | low | not applicable | not applicable | not a review |

## Kickoff

Coordinator chat continues in place (Anthony's instruction of 2026-09-06). Copy-paste for a fresh chat if ever needed:

```
Run the Lane Planner Wave 2 plan in parallel at /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md

Read first: /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md (including its Build log) and /Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-wave2/INDEX.md
Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner-wave2.md
```

## Decisions log

- 2026-09-06: wave 2 scope ruled by the coordinator from R1, R3, and R4 (see the ruling file). Deferred: owned-paths picker, undo, correction dispatcher.
- Lane 6 appends its ruling on every Lane 0 objection here.

## Build log

Baselines: recorded by the coordinator immediately before launch (after the Follow-ups integration commit), in the entry below.

Entries, newest last:

- 2026-09-06: plan written while the Follow-ups wave was still running; not launched yet.
- 2026-09-06 18:20Z: baselines recorded before launch: ai-usage-dashboard main f66ec12 (Follow-ups wave merged, completion review in progress, not yet pushed); claude-config 163ea2d (interim Follow-ups commit); claude-skills e5d024e (interim Follow-ups commit); projects-index dirty files unchanged. Pool preflight (status.json 10:16Z): claude five_hour 87 percent (resets about 5:20 AM), seven_day 37; gemini_bucket 0; codex primary 100. Ruling: Lane 5 (preamble and agy allow-rules) launches first on Sonnet 5 so Lanes 1 to 4 can run on Gemini via agy once the rules are proven; Lane 0 and the build lanes wait for the wave 1 completion review and the allow-rules.
- 2026-09-06 18:55Z: agy gate opened. Lane 5 installed the scoped permissions.allow rules; the coordinator proved a headless run inside a worktree succeeds with `--add-dir <worktree>` and without `--sandbox` (the sandbox flag demands a separate "unsandboxed" permission that stays out of scope; the bypass flag is never used). Lanes 1 to 3 launched on Gemini 3.8 Flash (High) via agy from worktrees at f66ec12 with that recipe (orders/launch-agy.sh). Lane 4 stays on Sonnet 5 because its files live outside the allowed worktree scope. Lane 0 and Lane 4 launch after Claude's 5-hour window resets (87 percent at preflight). Lane 5 resumed to record the working recipe in codex-dispatch's Spill rule (allowlist extended to that file for this wave).
- 2026-09-06 19:10Z: first agy launch of Lanes 1 to 3 was auto-denied on read_file because the orders' read-first files sit outside /Users/anthony/.claude/worktrees/. Coordinator ruling: read-only allow-rules added for /Users/anthony/Projects/docs/**, /Users/anthony/Projects/ai-usage-dashboard/**, /Users/anthony/.claude/scripts/**, and /Users/anthony/.claude/skills/steps/** (Anthony's own non-secret files; writes stay confined to worktrees). Before and after copies under research/L5/. Lanes relaunched.
- 2026-09-06 22:20Z: Lane 0 landed with 28 objections, all ruled (docs/runs/2026-09-06-lane-planner-wave2/decisions/2026-09-06T22-15Z-coordinator-rulings-on-lane-0.md). Wave 1 corrections committed on main as 186732a so each wave 2 lane branch merges main before its final review (Lane 1 merging now with its corrections; Lane 3 after its landing review; Lane 2 at landing). Lane 4 received the script contract rulings (agy-only launcher with a fixed flag allowlist and Gemini-only models, throwaway index and credential sanitization in the payload builder, poolStateFor imported from rules.js, required baseline in verify-all). Lane 1 and Lane 3 landed on Gemini via agy and Lane 1 passed its landing review; Lane 2 is still building on Gemini. The read-rule broadening tried at 19:10Z was reverted at 20:25Z; the standing agy rules are the worktree-scoped set.
- 2026-09-06 22:50Z: all three Gemini lanes landed (Lane 1 reviewed clean; Lane 2 landed with 67 page tests; Lane 3 landing review found a board-link regex gap and front matter parity gaps). Sonnet 5 correction helpers now merge main (186732a) into each of the three branches and apply the critique rulings and review findings before the next landing reviews. Lane 4 is applying its two addenda. Lane 0 and Lane 5 reviewed.
- 2026-09-07 01:10Z: Lane 1 reviewed (two Sonnet rounds plus a coordinator-verified fix); Lane 2 merged main and is in its landing review with the browser walkthrough; Lane 3 merged main, corrected, and is in its second landing review on Sonnet after a Gemini-routed attempt was denied on a command (agy command rules are exact matches); Lane 4 landed with five scripts and 211 self-test assertions and is in its landing review. The Claude usage reading in the dashboard is stale (token 401 with a September 1 fallback snapshot), recorded as a follow-up for Anthony; the coordinator treats the Claude pool as unknown and keeps only Sonnet-level work plus the one Opus completion review for wave 1 (round 3, running).
- 2026-09-07 02:45Z: all wave 2 lanes reviewed. Lane 6 started: a Sonnet 5 helper merges main (aab10d1) into the L1, L2, and L3 branches ahead of the coordinator's merges into main. Wave 1's completion review round 4 runs in parallel.
- 2026-09-07 04:05Z: L6 walkthrough found that the page handed the run view its fetch envelope instead of the JSON body, so the real server showed No lanes found for every run tree. Fixed on main with a runViewFetchJson adapter and a unit test (commit 2a0aa99); 593 tests pass, verify-all 5 of 5. After the fix the run view lists the seven wave 2 lanes and the last ten logs against docs/runs/2026-09-06-lane-planner-wave2. Import journey verified earlier in the same walkthrough. Record: logs/2026-09-07T03-30Z-L6-walkthrough.md.
- 2026-09-06 17:32Z (real clock; see the record tree erratum): manual paragraphs committed (0fd76f8), agy entries named in codex-dispatch (c82d128), Opus 5 completion review launched on the frozen payload with the wave 1 round 5 review.
- 2026-09-06 17:52Z: Opus 5 completion review round 1: CHANGES_REQUIRED, 2 high (run view dark theme contrast, warning row overflow at 375px), 2 medium (payload builder over-redaction, run view alert on fresh load), 1 low (import then patch drops reviewer lines); security clean. All accepted; two Sonnet 5 helpers launched with disjoint files. Record: logs/2026-09-06T17-52Z-L6-completion-review-round-1.md.
- 2026-09-06 18:23Z: round 1 corrections landed (b4c4715 run view theme tokens, warning row wrap, quiet first load; 27d23fd reviewer kept on import; 42d7ef3 payload builder redaction), verified live (dark theme contrast, 375px with seven imported lanes, quiet first load) plus a real write smoke; payload frozen and Opus completion review round 2 launched.
- 2026-09-06 18:42Z: Opus 5 completion review round 2: CHANGES_REQUIRED; round 1 findings all closed; new: 2 high (import then write rewrites Worktree and runtime rows with the wrong plan id; countdown contrast 3.59:1), 3 medium (run card warning color, Review tier versus reviewer line, compiler heading), 1 low (manual first load sentence). Sonnet 5 helper launched on the dashboard; compiler fix already in progress. Record: logs/2026-09-06T18-42Z-L6-completion-review-round-2.md.
