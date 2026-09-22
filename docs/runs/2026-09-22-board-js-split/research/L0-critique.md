# Lane 0: plan critic, board.js split

Plan under review: `/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-BOARD-JS-SPLIT.md`
Critic: Claude Opus 5 high, read-only (Anthony's lane change, 2026-09-22; the plan and the
L0 envelope both named Codex `gpt-5.6-sol` high).
Repo state when checked: `ai-usage-dashboard` on `main` at `0466f7b`, working tree clean.
Method: every claim below was checked against the real files, not against the plan's prose.

Verdict: **SAFE WITH THE LISTED REVISIONS.** Findings 1 and 2 are wrong statements of fact in
the plan that must be corrected in the plan text before Section 1 starts. Neither changes the
nine module boundaries, so the section boundaries hold.

---

## Blocking findings

### 1. `preview.js` does NOT fall below the cycle. The plan's central cycle claim is wrong.

- Where: plan, "The dependency shape, and why it is safe", the bullet beginning "**Below the cycle, acyclic:**".
- Severity: **BLOCKING** (wrong fact, published as verified).
- **This does NOT change the module boundaries.** It changes the cycle membership the plan
  documents, and it deletes the plan's stated reason for creating `preview.js` at all.

The plan says `renderPreview` "calls only `planPathFor` and `runTreePathFor`, both internal."
It does not. `renderPreview` (`dashboard/lane-planner/board.js:1351-1352`) opens with:

```
const layout = buildLayout();
const apiLayout = toApiLayout(layout);
```

Both come from `layout.js` (`board.js:24`). That closes a loop:

```
preview.js  -> layout.js      (buildLayout, toApiLayout)
layout.js   -> warnings.js    (layout.js:11, resolveOverrideSlotId)
warnings.js -> board.js       (warnings.js:13, "import { findSlot, renderAll } from './board.js'")
board.js    -> preview.js     (renderAll calls renderPreview, board.js:1390)
```

So `preview.js` sits **inside** the cycle, which becomes eight modules, not seven:
`{board, selection, tray, slot, columns, teams-strip, view, preview}`.

Two consequences:

- The stated benefit is false. The plan says moving `renderPreview` below the cycle "removes
  all four of those edges." The four calling edges are real (`renderPreview` is called from
  `renderSlot` at `board.js:573, 588, 674`, from `renderIntegrationColumn` at `842`, from
  `renderTeamsStrip` at `888, 902, 961, 1023`, and from `renderAll` at `1390`), but they are
  not removed. They become four edges into a module that is still a cycle member.
- The plan's "one allowed cycle" list is incomplete, and Section 1 is the section that creates
  `preview.js`, so the wrong list is in front of the writer at exactly the wrong moment.

This is not a page-load break. `renderPreview` touches `buildLayout` only inside the function
body, never while the module loads, so the plan's own load-time rule still holds and the
load-effects test still passes. The damage is to the plan's accuracy, not to the runtime.

**Fix:** in "The dependency shape", move `preview.js` out of the "below the cycle" bullet into
the cycle list, state the cycle as those eight modules, and restate `preview.js`'s
justification honestly: it is worth extracting because it takes 43 lines out of `board.js`
and isolates the generator-facing code, not because it leaves the cycle. Leave `assign.js`
in the "below the cycle" bullet; see finding 3.

### 2. "board.js drops it" is false. `board.js` still needs `chartInstance` from `app.js`.

- Where: plan, "Export surface", final paragraph.
- Severity: **BLOCKING** (this is precisely the failure mode that bit the predecessor twice).

The plan says `chartInstance`, `chartMode` and `setChartMode` "move with `applyChartMode` into
`view.js`, so `view.js` takes on that import and board.js drops it."

`renderAll` stays in `board.js` and reads `chartInstance` directly (`board.js:1390-1394`):

```
if (chartInstance && typeof chartInstance.update === 'function') {
  try { chartInstance.update(toApiLayout(layout)); } catch {}
}
```

If Section 3 follows the plan literally and deletes `board.js:27`
(`import { chartInstance, chartMode, setChartMode } from './app.js';`), `board.js` ends with an
undefined `chartInstance`. That passes `node --check`, passes all 504 lane-planner tests, and
fails only in the journeys, because nothing in the unit tests renders the chart. This is the
same shape as both of the predecessor's two misses.

**Fix:** correct the sentence to say `chartMode` and `setChartMode` move to `view.js`, and
`board.js` keeps `import { chartInstance } from './app.js'`. `view.js` needs all three.

---

## Non-blocking findings (each would cost a section one review round)

### 3. The `assign.js` claim is right in its conclusion and wrong in its wording.

- Where: plan, same "Below the cycle, acyclic" bullet.

The plan says `assignToSlot` "calls only `findSlot` and `defaultFallbackFor`, both internal."
It also calls `defaultEffortFor` and `modelById` (`state.js`) and `announce` (`util.js`), and
reads `state` and `DEFAULTS`. The conclusion survives: none of `state.js`, `util.js` or
`catalog.js` imports back into the cycle, so `assign.js` really is acyclic. But a writer who
trusts "internal only" writes `assign.js` with no imports at all and ships a module with five
undefined names.

**Fix:** reword to "calls `findSlot` and `defaultFallbackFor` internally, plus `defaultEffortFor`,
`modelById` and `announce` from `state.js` and `util.js`, none of which import back into the
cycle."

### 4. The plan gives the writer no per-module import table, and two modules have names that
appear only inside a `...spread()`.

- Where: plan, "Interfaces". The predecessor lesson is quoted in "Verification commands" but
  never turned into a checklist.

`board.js` has 13 import lines feeding 32 external names across nine destination modules. The
plan leaves the entire redistribution to the writer's reading. The two names most likely to be
missed are the ones the predecessor was bitten by, because they appear only inside a spread:

- `nonCoordinatorModels` and `el`, used only at `board.js:644` inside `renderSlot`, which goes
  to **slot.js**.
- `MODELS` and `el`, used only at `board.js:926, 990, 1045` inside `renderTeamsStrip`, which
  goes to **teams-strip.js**.

**Fix:** paste this table into the plan's Interfaces section. It was derived mechanically by
matching every one of `board.js`'s 32 imported names against each declaration's real body.

| Module | External names it must import |
|---|---|
| `selection.js` | `state` |
| `assign.js` | `DEFAULTS`, `announce`, `defaultEffortFor`, `modelById`, `state` |
| `tray.js` | `MODELS`, `currentFocusKey`, `el`, `modelById`, `poolBadgeInfo`, `restoreFocus`, `setCountdownNodeRefs`, `state` |
| `slot.js` | `confirmDialog`, `defaultEffortFor`, `defaultTeamId`, `el`, `modelById`, `nonCoordinatorModels`, `renderWarningBadges`, `restoreFocus`, `slotRegistry`, `state` |
| `columns.js` | `coordinatorModels`, `defaultIntegrationTeamId`, `el`, `makeSlot`, `modelById`, `renderWarningBadges`, `state` |
| `teams-strip.js` | `MODELS`, `TEAM_DEFAULTS`, `currentFocusKey`, `defaultEffortFor`, `el`, `isOverridden`, `keepWarning`, `makeTeam`, `modelById`, `restoreFocus`, `state` |
| `view.js` | `buildLayout`, `chartInstance`, `chartMode`, `makeTeam`, `setChartMode`, `state`, `toApiLayout` |
| `preview.js` | `buildLayout`, `generatorMod`, `state`, `toApiLayout` |
| `board.js` keeps | `announce`, `buildLayout`, `chartInstance`, `checkLayout`, `currentFocusKey`, `isOverridden`, `renderWarningBadges`, `restartCountdownTick`, `restoreFocus`, `stableSlotUidForWireSlotId`, `state`, `toApiLayout` |

Cross-module imports are on top of these: `selection.js` needs `assignToSlot`, `renderAll`,
`renderTray`; `board.js` needs `renderTray`, `renderTeamsStrip`, `renderPreview`, `renderColumn`,
`renderIntegrationColumn`; `columns.js` needs `renderSlot`, `laneIdForSlot`,
`removeLastRemovableSlot`, `renderPreview`.

### 5. `board.js` ends as TWO manifest ranges, contradicting "Every range stays contiguous."

- Where: plan, "Target modules", the sentence after the table.

`preview.js` (baseline 3417 to 3459) sits **between** the two declarations `board.js` keeps:
`renderBoard` (3372) and `renderAll` (3460). So `board.js`'s manifest entry becomes
`[[3372, 3416], [3460, 3477]]`, not one range. Every other module is contiguous. Verified
ranges, which also reproduce the plan's line counts exactly:

| Module | Baseline range | Lines |
|---|---|---|
| `selection.js` | `[2107, 2139]` | 33 |
| `assign.js` | `[2140, 2237]` | 98 |
| `tray.js` | `[2238, 2434]` | 197 |
| `slot.js` | `[2435, 2830]` | 396 |
| `columns.js` | `[2831, 2943]` | 113 |
| `teams-strip.js` | `[2944, 3260]` | 317 |
| `view.js` | `[3261, 3371]` | 111 |
| `preview.js` | `[3417, 3459]` | 43 |
| `board.js` | `[3372, 3416]`, `[3460, 3477]` | 63 |

**Fix:** correct the sentence, and paste this range table into the plan so no section has to
re-derive it.

### 6. The manifest must be updated per section, only for modules that section creates.

- Where: plan, Sections 1 to 3, each of which says "Update the manifest."

`scripts/check-lane-planner-split.mjs:459-460`: "A destination that is not in the module set
yet means the statement must still be in **app.js**." A section that adds all nine modules to
the manifest up front makes the checker demand every board.js statement be found in `app.js`,
where it is not, and the checker fails. Equally, `checkPlacement` rejects any existing module
file missing from the manifest (`check-lane-planner-split.mjs:471`), so a new module must land
in the manifest in the same commit that creates it.

**Fix:** change each section's wording to "add only this section's new modules to the manifest,
and carve their ranges out of `board.js`'s entry in the same edit."

### 7. "The fresh-graph hook's module list" does not exist. Nothing to extend.

- Where: plan, Section 1 ("Update the manifest and the fresh-graph hook's module list") and the
  run INDEX ("`tests/helpers/lane-planner-fresh-graph.mjs`, whose module list is the one piece
  of test plumbing this plan must extend").

`tests/helpers/lane-planner-fresh-graph.mjs:32` derives it from the manifest:

```
export const SPLIT_MODULES = Object.freeze(Object.keys(JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')).modules).sort());
```

Updating the manifest updates `SPLIT_MODULES` automatically. There is no hand-maintained list.
A writer hunting for one wastes a chat, or worse, adds a hardcoded list that then drifts.

**Fix:** delete the clause from Section 1 and from the INDEX, and say instead that the
fresh-graph hook needs no edit because it reads the manifest.

### 8. Section 1 breaks `warnings.js` and the plan does not say how to fix it.

- Where: plan, Section 1.

`warnings.js:13` is `import { findSlot, renderAll } from './board.js';`. Section 1 moves
`findSlot` to `assign.js`. The plan never says which of the two repairs applies: rewrite
`warnings.js` to import `findSlot` from `./assign.js` and `renderAll` from `./board.js`, or
have `board.js` re-export `findSlot` from `assign.js`. The writer must guess, and the guess
changes `app.js`'s export surface, which the export-surface test asserts with an exact
`deepEqual` (`tests/lane-planner-page.test.js:707`).

**Fix:** state the choice in Section 1. Splitting `warnings.js`'s import across the two modules
is the cleaner one: it keeps `APP_JS_TEMPORARY_SPLIT_EXPORTS` empty and adds no re-export.
The same question applies to `app.js:23` and `app.js:36`, which the plan does cover under
"Export surface".

### 9. The plan carries no fenced ```allowlist blocks, so no section can be compiled for Codex.

- Where: plan, Sections 1 to 4.

`compile-order.mjs` derives a work order's file allowlist from a fenced ```allowlist block in
the section and fails closed when it is absent. This plan has none. It does not bite today,
because Sections 1 to 3 are a Claude lane with Sonnet 5 as the fallback, but it does mean the
plan cannot spill to Codex without being edited first. (This critique hit it: the Lane 0
dispatch had to be assembled by hand.)

**Fix:** add a fenced ```allowlist block to each of Sections 1 to 4, or record in the Build log
that this plan is deliberately Claude-only and never compiles.

### 10. The run INDEX's baseline hash is stale.

- Where: `docs/runs/2026-09-22-board-js-split/INDEX.md`, Baselines table, `ad9683e`.

`main` is now `0466f7b`. The two intervening commits (`40c7c23`, `0466f7b`) are documentation
only: `git diff --stat ad9683e..HEAD -- dashboard/ scripts/ tests/` is empty, so no section's
work is affected. The statement baseline `c92a186` is correct and unaffected.

**Fix:** update the INDEX to `0466f7b`.

---

## Checked and found correct (no objection)

These were attacked directly and held. Recording what was checked, so the absence of a finding
is visible as a search rather than as silence.

- **The no-setter claim is fully correct.** `board.js` has exactly three non-function top-level
  declarations, and every read and write of each sits inside the single module it is moving to:
  - `touchGhost` (`board.js:232`, a `let`): read at `240, 241, 242, 264, 265`, assigned at
    `249` and `266`. Every one of those lines is inside `startTouchDrag` (`233` to `321`),
    which goes to `tray.js` with it. This was the one that could have forced a setter. It does not.
  - `TOUCH_DRAG_THRESHOLD_PX` (`board.js:231`, a `const`): read once, at `275`, inside
    `startTouchDrag`. Same module.
  - `VIEW_KEY` (`board.js:1208`, a `const`): read at `1213` (inside `applyView`, `1210` to
    `1256`) and `1278` (inside `initView`, `1275` to `1293`). Both go to `view.js`.
  No fourth non-function binding exists. `scripts/check-lane-planner-split.allow.json` should
  indeed end byte-identical, holding its three substitutions and two additions. The plan's
  instruction that a section needing a new allowlist entry must stop and ask is the right guard.

- **Both placement judgments are right. Keep them in `slot.js`.** `laneIdForSlot` is called
  exactly once, at `board.js:779`, and `removeLastRemovableSlot` exactly once, at `board.js:764`;
  both call sites are inside `renderColumn` (`753` to `787`), so the plan's caller claim is
  exact. Moving them to `columns.js` would save `columns.js` two imports, but `columns.js`
  already imports `renderSlot` from `slot.js`, so it adds no new module edge and no new cycle
  edge either way. Against that, moving them would split `slot.js`'s manifest range
  `[2435, 2830]` into three pieces and make Section 2's diff harder to review. Contiguity wins.
  Note that `removeLastRemovableSlot` is also on `app.js`'s export surface (`app.js:36`), which
  the plan's "Known placement judgments" section mentions only for `ownedPathsDisabledFor` and
  `writeStatusFor`; "Export surface" does cover it, so this is a cosmetic inconsistency between
  two sections, not a gap.

- **`slot.js` at 396 lines should stay one module.** The obvious seam is the two reviewer-block
  helpers (`renderReadOnlyCompletionReviewerBlock` 2435, `renderReviewerBlock` 2452, plus
  `ownedPathsDisabledFor` 2511 and `writeStatusFor` 2532) against `renderSlot` and below. But
  `renderSlot` alone is 249 lines (`board.js:472` to `720`) and is a single function that pure
  motion cannot divide, so a split would peel off about 96 lines and leave a 300-line module
  behind. That is not worth a tenth module, a second manifest range and an extra section. Hold
  it in reserve: if Section 2 proves too large for one chat, peel
  `[2435, 2549]` into `slot-reviewer.js` and say so in the Build log first.

- **The line arithmetic is exact.** All nine modules were re-derived from `board.js`'s real
  declaration offsets (current line + 2078 = baseline line; `renderAll` at current 1382 maps to
  baseline 3460, matching the plan). Section totals check out: Section 1 is 43 + 98 + 33 = 174,
  Section 2 is 197 + 396 = 593, Section 3 is 113 + 317 + 111 = 541, and 174 + 593 + 541 + 63 =
  1371, which is exactly the manifest's `board.js` range `[2107, 3477]`.

- **`board.js` really does hold 34 top-level declarations**, confirmed by the checker's own
  output ("board.js 34") and by counting the declaration list directly.

- **The verification commands work and their floors are honest.** `node --test
  tests/lane-planner-*.test.js` passes 504 of 504 on `main` right now, matching the plan's floor
  exactly. `node scripts/check-lane-planner-split.mjs c92a186 --manifest ...` exits 0 with both
  OK lines and the five expected allowlist notes.

- **`selection.js` is correctly placed inside the cycle.** `selectCard` and `selectSlot` call
  `assignToSlot` (assign.js), `renderAll` (board.js) and `renderTray` (tray.js), all inside
  function bodies, so it is a cycle member that respects the load-time rule.

- **Settled decisions were not re-litigated**: pure code motion, the parity baseline, the
  never-re-record rule for `baseline/fixed/` and `load-effects.json`, the "no change to what the
  page looks like or does" goal line, and Steps mode with Opus writing Sections 1 to 3.

---

## What must change before Section 1 starts

1. Finding 1: correct the cycle to eight modules and restate why `preview.js` is worth extracting.
2. Finding 2: correct "board.js drops it"; `board.js` keeps `chartInstance`.
3. Findings 3 to 8: fold the wording fixes, the import table and the range table into Interfaces,
   and fix Section 1's manifest, fresh-graph and `warnings.js` instructions.
4. Findings 9 and 10 are housekeeping and can ride along with any of the above.

The nine module boundaries stand. The section boundaries stand. No section needs resizing.
