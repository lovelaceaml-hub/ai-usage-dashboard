# Lane 0 kickoff envelope: plan critic

Setup: frontier · high (fallback: balanced · medium) · Lane: Codex `gpt-5.6-sol` · high, read-only (fallback Claude Sonnet 5 · high, read-only) · Agents: none · Review: none (this lane is the review) · Hygiene: none

## Execution envelope

- Project / unit: Lane Planner board.js split (September 2026), **Lane 0: plan critic**. Attack the plan before Section 1 starts. This is the plan-review gate the shared policy requires for a plan of three or more sections.
- Lane: Codex `gpt-5.6-sol` · high, **read-only**. Codex primary read 95 percent on 2026-09-22, so probe before dispatching; if the pool refuses, fall back to Claude Sonnet 5 · high, read-only. Never let this lane write code.
- Read first:
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md` (the whole plan)
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/INDEX.md`
  - `/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/board.js` (the file being split, 1,400 lines)
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md`, especially its Interfaces and its Build log, because this plan reuses that plan's tooling, its allowlist and its parity baseline
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-lane-planner-split/research/L0-critique.md`, the predecessor critique, so this one does not repeat findings that are already settled
- Worktree: **none, read-only.** This lane changes no file except its own output.
- Baseline: main at `ad9683e`. The checker's statement baseline stays `c92a186`.

## What to attack

The plan's own four questions, and anything else that would cost a section a rewrite:

1. **Module boundaries.** Nine modules, 34 declarations. Are the seams right? Is `slot.js` at roughly 396 baseline lines still too big to be worth it, and if so where does it divide?
2. **The cycle analysis.** The plan claims `assign.js` and `preview.js` fall **below** the cycle (their functions call only their own module's helpers), leaving one allowed cycle of seven modules. Verify both claims against the real bodies, not the plan's prose. A wrong claim here is the one thing that could break page load rather than a test.
3. **The no-setter claim.** The plan states that `touchGhost`, `TOUCH_DRAG_THRESHOLD_PX` and `VIEW_KEY` are each only touched inside the module they are going to, so no setter substitution is needed and `scripts/check-lane-planner-split.allow.json` must end byte-identical to how it starts. Check it.
4. **The two placement judgments.** `laneIdForSlot` and `removeLastRemovableSlot` go to `slot.js` by contiguity although only `renderColumn` (columns.js) calls them. Acceptable, or worth breaking contiguity for?
5. **Section boundaries.** Sections 1 to 3 are 174, 593 and 541 baseline lines. Does each fit one chat, and does each leave the tree in a state where every verification command passes?
6. **Anything the predecessor learned that this plan has dropped.** The app.js split was bitten twice by imports that passed `node --check` and every unit test and were caught only by the journeys, once by a name used only behind a `...spread()` and once by a sibling module shadowing a same-named local. Does this plan carry those lessons forward well enough?

## Ground rules

- Read-only. Produce findings, not edits.
- Every finding names the file and line it is about, says whether it is blocking or not, and proposes a concrete fix. A finding the plan already addresses is not a finding; say so and move on.
- Do not re-litigate settled decisions: pure code motion, the parity baseline, the "no change to what the page looks like or does" goal line, and Anthony's choice of Steps with Opus writing.
- If a finding would change the module boundaries, say so explicitly, because the section boundaries depend on them and the plan must be revised before Section 1 starts rather than during it.

## Output

- Record file: `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/research/L0-critique.md`
- Numbered findings, blocking ones first, each with file, line, why it matters and the proposed fix.
- A closing verdict: is the plan safe to start as written, safe with the listed revisions, or does it need rethinking?

## Safety facts

- Read-only lane. No worktree, no commits, no pushes.
- `data/` holds live local state and is never committed or modified.
- Do not run the collector or restart it; this lane needs no running page.
- No credentials are involved.
- Gate: the plan file and the run INDEX must both exist and both say the plan is approved, Steps mode, Opus writes. If either is missing or says otherwise, stop and report.
