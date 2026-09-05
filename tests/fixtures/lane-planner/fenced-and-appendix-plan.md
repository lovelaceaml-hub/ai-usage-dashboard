# Fenced And Appendix Plan

## Context

Stub context that must survive untouched.

## Settled interfaces

Lane 1 owns these interfaces.

### Setup line format the generator emits

```markdown
### Lane <N>: <Title>
Setup: <model> · <effort> · Lane: <Codex | Claude | Antigravity> · Review: <controller | controller + independent | none>
```

## Lanes

Runner: fresh-chats

For reference, a lane block looks like this:

```markdown
### Lane 7: Example

Setup: Opus 5 · high · Lane: Claude · Review: none
  Claude: Opus 5 · high
  Codex: (not used for this lane)
  Antigravity: (not used for this lane)
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: controller=none; independent=none
Hygiene: none (read-only critic lane)
```

### Lane 0: Attack this plan

Setup: Opus 5 · high · Lane: Claude · Review: none
  Claude: Opus 5 · high
  Codex: (not used for this lane)
  Antigravity: (not used for this lane)
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: controller=none (this lane is the reviewer); independent=none
Hygiene: none (read-only critic lane)

Work order:
1. Do the critique.

### Lane 1: Plan generator and catalog

Setup: Sonnet 5 · medium · Lane: Claude · Review: controller
  Claude: Sonnet 5 · medium
  Codex: (not used for this lane)
  Antigravity: (not used for this lane)
Worktree: /Users/anthony/.claude/worktrees/fenced-appendix-plan/L1
Depends on: none
Agents: none
Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none
Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)

Work order:
1. Write catalog.js.

## Appendix

Some appendix prose that must survive untouched.

```markdown
### Lane 9: Old

Setup: Haiku 4.5 · low · Lane: Claude · Review: none
  Claude: Haiku 4.5 · low
  Codex: (not used for this lane)
  Antigravity: (not used for this lane)
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: controller=none; independent=none
Hygiene: none (read-only critic lane)
```

Closing appendix prose that must survive untouched.
