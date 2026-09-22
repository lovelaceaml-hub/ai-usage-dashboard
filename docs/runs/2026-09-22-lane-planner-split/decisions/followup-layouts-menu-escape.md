# Follow-up: Escape should close the Layouts menu

Status: **done, 2026-09-22**, on main before the split plan finished
Filed: 2026-09-22, from Section 2's journey 1 finding (`lanes/S2.md`, deviation 5)
Writer: Claude Opus 5

## How this landed early

It was first filed as blocked: the split plan is pure code motion and forbids
behavior changes to `dashboard/lane-planner/*.js` until it finishes
(`AGENTS.md`), and Sections 3 to 6 were all still `planned`. Anthony then
authorized it directly ("just do it now"), which is his own plan's freeze to
lift. It landed as a single allowlisted exception with every parity tool
updated in step, so Sections 3 to 5 stay verifiable.

**Sections 3 to 5 must know three things:**

1. `scripts/check-lane-planner-split.allow.json` now holds one `substitutions`
   entry for `initHeaderFields`. It is the only non-motion entry; anything else
   appearing there is a mistake. `initHeaderFields` sits in the manifest's
   app.js range (baseline lines 4889 to 5086), so it never moves. Section 5
   moves `toggleLayoutsMenu` (baseline line 4118) to `layouts-menu.js` and
   leaves the wiring, including this handler, in app.js.
2. `baseline/fixed/journeys.json` was re-recorded. Journey 1 gained a
   `menuFocused` fact and its `menuClosed` facts changed. All ten screenshots
   re-recorded byte-identical and the other six journeys are unchanged, so
   parity comparisons are unaffected apart from journey 1.
3. `tests/fixtures/lane-planner-split/load-effects.json` gained one entry by
   hand (not re-recorded): `document.addEventListener keydown function` after
   the existing click entry, in both mock and live mode.

## The defect

Opening the Layouts menu (button `#layouts-menu-btn`, panel `#layouts-menu-panel`)
and pressing Escape does nothing. There is no Escape handler for the menu. The
global Escape listener only clears card or slot selection:

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && (state.selectedCardId || state.selectedSlotUid)) {
        clearSelection();
        renderAll();
      }
    });

Recorded fact, `baseline/fixed/journeys.json`, journey `1-keyboard`, after Escape:

    "menuClosed": { "hidden": false, "expanded": "true", "focus": "layouts-toggle" }

The panel stays visible, `aria-expanded` stays `"true"`. A keyboard or screen
reader user has no way to dismiss the menu without clicking away.

## Wanted behavior

Escape while the menu is open closes the panel, sets `aria-expanded="false"` and
returns focus to `#layouts-menu-btn`, and the existing global Escape that clears
card or slot selection keeps working when the menu is not open.

## Ready-to-apply design

1. Add a menu-scoped Escape handler in `layouts-menu.js` (after Section 5) or in
   `app.js` next to `toggleLayoutsMenu` (if this lands before Section 5). Guard it
   on the panel being open, call `toggleLayoutsMenu(false)`, then
   `document.getElementById('layouts-menu-btn')?.focus()`.
2. Make it run before the global selection handler, or have it call
   `ev.stopPropagation()` after handling, so one Escape does not both close the
   menu and clear a selection. `toggleLayoutsMenu(false)` already sets
   `aria-expanded="false"` and re-adds `hidden`, so no duplicate attribute work
   is needed.
3. Leave the outside-click path (`isOutsideLayoutsMenuClick`) untouched.

## Verification, all run on main's working tree 2026-09-22

- `npm test`: 809 of 809 (804 before, plus the 5 new tests below).
- New tests in `tests/lane-planner-page.test.js`: Escape closes the menu and
  returns focus; Escape with the menu open does not also clear a selection and
  the next Escape does; Escape with the menu shut still clears a selection and
  does not steal focus; Escape stands aside while a dialog is open; a
  non-Escape key does nothing. They use a document stub that records each
  keydown listener's capture flag and replays capture before bubble, which is
  what makes the precedence assertion meaningful.
- `scripts/check-lane-planner-split.mjs c92a186 --manifest ...`: OK, 157
  statements, one allowed substitution.
- Load effects match the patched fixture in mock and live mode.
- Journeys `--compare` against the re-recorded baseline: 7 of 7 journeys and
  10 of 10 screenshots, 0 differing pixels.
- `node --check` over collector, dashboard, scripts and tests: clean.
- `sqlite3 data/usage.db 'PRAGMA quick_check;'`: ok.
- Live page at `http://127.0.0.1:8990/lane-planner`, real Escape keypresses:
  desktop, focus moved into the panel first, Escape gave `hidden: true`,
  `aria-expanded: "false"`, focus back on `#layouts-menu-btn`; same at a 375 px
  viewport; with a card selected, the first Escape closed only the menu and the
  second cleared the selection.

## One thing observed and deliberately not changed

A modal `promptDialog` opened over the menu (Save current as...) did not close
on the synthesized Escape the browser tooling sends. That reproduces exactly
the same way on the unmodified `app.js` at HEAD, so it is pre-existing and
almost certainly the synthesized key not reaching Chrome's native dialog
cancel rather than a page defect. This change is neutral there by design: the
handler returns before `stopPropagation()` whenever `isDialogOpen()` is true.
Worth confirming by hand with a real keyboard some time; not part of this fix.
