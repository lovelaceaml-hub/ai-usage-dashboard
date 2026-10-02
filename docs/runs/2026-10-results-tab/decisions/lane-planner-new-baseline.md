# Decision: a new Lane Planner reference set for the current models

Status: **approved, 2026-10-02**, recorded by Lane 3 of `docs/PLAN-2026-10-RESULTS-TAB.md`
Writer: Claude Opus 5.5 (Lane 3 writer), on the coordinator's ruling

## Anthony's words

"Save new reference, keep old" (2026-10-02, relayed by the coordinator as ruling M3).

## Why

The Lane Planner page was frozen by the September split plan: every change to
`dashboard/lane-planner/*.js` had to be pure code motion, checked two ways.

1. `scripts/check-lane-planner-split.mjs` compares every statement with the
   c92a186 baseline; only entries in `scripts/check-lane-planner-split.allow.json`
   may differ.
2. `docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare`
   replays seven scripted journeys and ten screenshots against a recorded set.

Lane 3 deliberately changed what the page shows: the model tray now lists only
today's models (routing table of 2026-10-01 and 2026-10-02), retired models in
saved or imported plans are kept and marked "(retired)", and filled slots show
a track-record badge from `GET /api/results`. Both checks therefore report
differences that are the new behavior, not mistakes. Anthony approved recording
a new reference instead of forcing the page back to the old one.

## What changed

- **Allowlist:** Lane 3's substitutions and new functions now sit in
  `scripts/check-lane-planner-split.allow.json`, each with its exact before and
  after text and a reason starting "Results plan 2026-10, Lane 3". The
  AGENTS.md split command prints OK on its own again.
- **New journeys reference:** recorded into
  `docs/runs/2026-10-results-tab/baseline/fixed/` with the unchanged September
  script (`docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs`,
  which writes wherever it is pointed, so it was not copied). Compare against
  the new set: 7 of 7 journeys and 10 of 10 screenshots, 0 differing pixels.
- **Kept as history:** `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/`
  is untouched. It still describes the page before 2026-10-02.
- **AGENTS.md:** the journeys command and the never-re-record rule now name the
  new set.

## Differences from the September set (all expected)

| Journey or screenshot | September | Now | Cause |
|---|---|---|---|
| 1-keyboard | first tray card `card:fable-5-1` | `card:opus-5-5` | Fable 5.1 retired; Opus 5.5 is the first card |
| 2-dialog | status names "Writer lane (Opus 5)" | "(Opus 5.5)" | the dragged card is Opus 5.5 |
| 3-drag, 4-touch | card `opus-5`, slot shows "Opus 5" | `opus-5-5`, "Opus 5.5" | same |
| 5-preset | critic "Opus 5"; 1 warning (Fable 5.1's `seven_day_fable` window unreadable) | critic "Opus 5.5"; 0 warnings | preset now uses Opus 5.5 for critic and coordinator; Fable's pool window no longer consulted |
| 6-write-preview | plan markdown 2000 characters | 2027 characters, new hash | model names in the setup lines, and the default Hygiene sentence now reads "(fallback: the Opus 5.5 controller does it itself)" instead of naming Haiku 4.5 |
| 7-chart | | unchanged | |
| desktop 1 to 4, phone 1 to 4 screenshots | taller pages | 113 to 131 pixels shorter | five tray cards instead of fourteen |
| desktop 5, phone 5 (team chart) | Fable 5.1 coordinator label | Opus 5.5 | coordinator default |

The kickoff prompt hash is unchanged.

## Verification, worktree `lane/2026-10-results-tab/L3`, 2026-10-02

- `node --test 'tests/**/*.test.js'`: 0 failing.
- `node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`: OK, no unused allowlist entries.
- `node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-10-results-tab/baseline/fixed --serve .`: 7 of 7, 10 of 10.
- `tests/fixtures/lane-planner-split/load-effects.json` is unchanged and its test passes: a failed status poll never asks for track records.
