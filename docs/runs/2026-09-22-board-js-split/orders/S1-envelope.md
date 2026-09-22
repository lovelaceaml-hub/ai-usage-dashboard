# Section 1 kickoff envelope: the acyclic leaves and selection

Setup: frontier · high (fallback: balanced · medium) · Lane: Claude, Opus 5 · high writes (fallback Sonnet 5 · high, same worktree) · Agents: none · Review: controller Sonnet 5 · high, read-only · Hygiene: Haiku 4.5 · low before the review

## Execution envelope

- Project / unit: Lane Planner board.js split (September 2026), **Section 1: The acyclic leaves and selection**.
- Lane: Claude, Opus 5 · high. Anthony confirmed Opus for this section on 2026-09-22. If the Claude weekly runs out mid-section, spill to Sonnet 5 · high **in this same worktree** and record it in the Build log.
- Read first:
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md`, the whole plan **including its Build log**
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/INDEX.md`
  - `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/research/L0-critique.md`, the Lane 0 critique. Its findings are already folded into the plan, but the critique carries the evidence and the line numbers behind each one.
- Worktree: **`/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1`**, branch `lane/2026-09-22-board-js-split/S1`, already created, based on `eae574f`. Work there, not in `/Users/anthony/Projects/ai-usage-dashboard`.
- Baseline: the worktree branches from `eae574f` on main. The checker's statement baseline stays `c92a186`.

## In scope

Create three modules in `dashboard/lane-planner/`, as pure code motion, 174 baseline lines total:

- `selection.js`: `clearSelection`, `selectCard`, `selectSlot` (baseline `[2107, 2139]`, 33 lines)
- `assign.js`: `findSlot`, `defaultFallbackFor`, `assignToSlot` (baseline `[2140, 2237]`, 98 lines)
- `preview.js`: `planPathFor`, `runTreePathFor`, `renderPreview` (baseline `[3417, 3459]`, 43 lines)

Then the four repairs the plan now names explicitly:

1. **Manifest, this section's three modules only.** In `scripts/check-lane-planner-split.manifest.json`, add exactly:
   - `selection.js`: `[[2107, 2139]]`
   - `assign.js`: `[[2140, 2237]]`
   - `preview.js`: `[[3417, 3459]]`

   and in the same edit carve those three ranges out of `board.js`'s current `[[2107, 3477]]`, leaving `board.js` as `[[2238, 3416], [3460, 3477]]`. Every baseline statement must still fall in exactly one range. Do not add a module this section does not create: the checker then demands that module's statements in `app.js`, where they are not, and fails.
2. **The fresh-graph hook needs no edit.** `tests/helpers/lane-planner-fresh-graph.mjs` derives `SPLIT_MODULES` from the manifest (`Object.keys(...modules)`), so the manifest edit updates it. There is no hand-maintained list. Do not add one.
3. **Repair `warnings.js`.** `dashboard/lane-planner/warnings.js:13` is `import { findSlot, renderAll } from './board.js';` and `findSlot` moves to `assign.js` here. Split that import across the two modules. Do **not** re-export `findSlot` from `board.js`: splitting keeps `APP_JS_TEMPORARY_SPLIT_EXPORTS` empty.
4. **Repair `app.js`.** `app.js:23` imports `clearSelection` and `renderPreview` from `board.js`; `app.js:36` re-exports `assignToSlot`, `defaultFallbackFor` and `findSlot` from `board.js`. Repoint each name at the module that now owns it. The export-surface test is an exact `deepEqual`, so the surface must come out unchanged in content.

Use the plan's per-module import table (Interfaces) rather than recomputing imports. For this section it is:

- `selection.js`: `state`, plus `assignToSlot` (assign.js), `renderAll` and `renderTray` (board.js)
- `assign.js`: `DEFAULTS` (catalog.js), `announce` (util.js), `defaultEffortFor`, `modelById`, `state` (state.js). **`assignToSlot` calls `defaultEffortFor`, `modelById` and `announce` as well as its two internal helpers**; the earlier "calls only findSlot and defaultFallbackFor" wording was wrong and Lane 0 corrected it.
- `preview.js`: `buildLayout`, `toApiLayout` (layout.js), `generatorMod` (generator.js), `state` (state.js)

Note that `preview.js` is a **cycle member**, not a module below the cycle. Lane 0 corrected this: `preview.js` imports `layout.js`, which imports `warnings.js`, which imports `board.js`, which calls `renderPreview` back. That is fine, because `renderPreview` touches `layout.js` only inside the function body, never while the module loads. Do not try to "fix" it.

```allowlist
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1/dashboard/lane-planner/board.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1/dashboard/lane-planner/preview.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1/dashboard/lane-planner/assign.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1/dashboard/lane-planner/selection.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1/dashboard/lane-planner/warnings.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1/dashboard/lane-planner/app.js
/Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1/scripts/check-lane-planner-split.manifest.json
```

## Protected, out of scope

- **Sections 2 and 3's modules.** Do not create `tray.js`, `slot.js`, `columns.js`, `teams-strip.js` or `view.js`, and do not move their declarations. `board.js` keeps them this section.
- `scripts/check-lane-planner-split.allow.json` must end this section **byte-identical** to how it starts. Lane 0 verified that no setter substitution is needed anywhere in this plan. If you believe you need a new allowlist entry, you have found something the plan did not predict: **stop and report, do not add one.**
- **Never re-record** `docs/runs/2026-09-22-lane-planner-split/baseline/fixed/` or `tests/fixtures/lane-planner-split/load-effects.json`. They are the parity baseline. If a journey differs, the code is wrong, not the baseline.
- `data/` holds live local state, is gitignored, and is **absent from this worktree**. Never commit or modify it.
- `dashboard/lane-planner/index.html`, `style.css` and `team-chart.css` must stay byte-identical to `c92a186`.
- No deploy, no collector restart, no `scripts/install.sh`.

## Acceptance

Pure code motion. The page looks and behaves exactly as it does now. All three modules exist, `board.js` no longer declares their nine functions, and every verification command below passes from the worktree.

## Verify (from the worktree)

```
cd /Users/anthony/.claude/worktrees/2026-09-22-board-js-split/S1
node --test tests/lane-planner-*.test.js    # 504 on main right now; never drops below 504
npm test                                    # count never drops below 811 (no deps to install)
for f in dashboard/lane-planner/*.js; do node --check "$f" || exit 1; done
node scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json
git diff c92a186 -- dashboard/lane-planner/index.html dashboard/lane-planner/style.css dashboard/lane-planner/team-chart.css   # must be empty
```

Then the journeys, which are the gate that actually matters. The app.js split was bitten twice by imports that passed `node --check` and every unit test and failed only here, because the unit tests never render slots, the tray or the board:

```
node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --url <a static server on this worktree>?mock=1
```

**Run the journeys before trusting a move, not after committing it.**

The `sqlite3 data/usage.db 'PRAGMA quick_check;'` check has no meaning in this worktree, because `data/` is not here. Run it in `/Users/anthony/Projects/ai-usage-dashboard` if you want it, and say which tree you ran it in.

## Completion output

Append the Build log pre-review facts to the plan, run the Haiku 4.5 · low hygiene sweep, then the Sonnet 5 · high read-only review, record the result, commit and push the lane branch, and write the record file. Then stop and hand off Section 2 without starting it.

- Record file: `/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-22-board-js-split/lanes/S1.md`
- Board: pending, none published for this plan
- Critique: Lane 0, Claude Opus 5 · high, complete, at `research/L0-critique.md`

## Safety facts

- Private GitHub remote `lovelaceaml-hub/ai-usage-dashboard`, visibility confirmed private on 2026-09-22. Push the lane branch; the coordinator merges to `main`.
- No credentials are involved anywhere in this section.
- The collector runs on loopback `127.0.0.1:8990`. Do not restart it, do not broaden the bind address.
- Gate: the plan's Build log must show Lane 0 complete and its findings applied (entries dated 2026-09-22). If it does not, stop and report rather than working.
