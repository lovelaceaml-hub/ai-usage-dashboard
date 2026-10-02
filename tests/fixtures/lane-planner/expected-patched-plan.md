# Sample Plan

## Context

Some context stub text that must survive untouched, word for word, no matter what the layout says.

## Decisions locked

1. Some locked decision text that the patch must never rewrite.

## Lanes

Runner: coordinator

### Lane 0: Attack this plan

Setup: Opus 5 · xhigh · Lane: Claude · Review: none
  Claude: Opus 5 · xhigh
  Codex: (not used for this lane)
  Antigravity: (not used for this lane)
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: controller=none (this lane is the reviewer); independent=none
Hygiene: none (read-only critic lane)

Mandate, quoted verbatim into the subagent's brief, that must survive untouched: "All material objections, severity ranked, with evidence for each."

Work order:
1. Do the critique.
2. Write findings to research/attack.md.

### Lane 1: Plan generator and catalog

The pure module layer: no server, no DOM, no network. This is the lane the other two build against. This whole paragraph sits between the header and the Setup line and must survive untouched.

Setup: Sonnet 5 · medium · Lane: Claude · Review: controller
  Claude: Sonnet 5 · medium
  Codex: (not used for this lane)
  Antigravity: (not used for this lane)
Worktree: /Users/anthony/.claude/worktrees/2026-09-05-sample-plan/L1
Depends on: none
Agents: none
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high
Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback: the Opus 5.5 controller does it itself)

```allowlist
# Lane 1 owns these paths.
/Users/anthony/.claude/worktrees/sample-plan/L1/dashboard/lane-planner/catalog.js
```

Acceptance criteria that must survive untouched: the module exports MODELS, ROLES, DEFAULTS, PRESETS, exactly as named in Settled interfaces.

Work order:
1. Write catalog.js with the model catalog.
2. Write the tests.

### Lane 2: A retired research lane

Setup: Haiku 4.5 · low · Lane: Claude · Review: none
  Claude: Haiku 4.5 · low
  Codex: (not used for this lane)
  Antigravity: (not used for this lane)
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: controller=none; independent=none
Hygiene: none (read-only critic lane)

This lane was cut from the plan's current layout and must never be deleted from the file, only flagged, because deleting a lane's record silently would erase its history.


### Lane 3: New research lane

Setup: Gemini 3.8 Flash · high · Lane: Antigravity · Review: none
  Claude: (not used for this lane)
  Codex: (not used for this lane)
  Antigravity: Gemini 3.8 Flash · high
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: controller=none; independent=none
Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback: the Opus 5.5 controller does it itself)

Work order:

(empty work-order stub, fill in before this lane runs)

## Order and runner facts

Runner: fresh-chats. This second Runner line is not the canonical one, is not directly under the Lanes heading, and must not be touched by the patch.

Some closing prose that must survive untouched.
