# Follow-up: Escape should close the Layouts menu

Status: **blocked until the split plan's Section 6 is complete**
Filed: 2026-09-22, from Section 2's journey 1 finding (`lanes/S2.md`, deviation 5)
Owner: unassigned (a behavior lane after the split, not part of it)

## Why this is blocked

`docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md` is pure code motion and forbids behavior
changes to `dashboard/lane-planner/*.js` until it finishes (`AGENTS.md`). As of
2026-09-22T16:48Z, Sections 3, 4, 5 and 6 are all `planned`, so this stays filed
and unimplemented. Section 5 is the section that creates `layouts-menu.js`, which
is where the fix should land once Section 6 closes.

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

## Required checks before it is done

- A focused test in `tests/lane-planner-page.test.js` using the existing
  `freshApp()` harness: open the menu, dispatch Escape, assert
  `panel.hidden === true`, `aria-expanded === "false"`, focus back on the toggle,
  and a second test that Escape still clears a selected card when the menu is shut.
- Journey 1's expected facts in `baseline/journeys.mjs` change from the recorded
  values above. That needs **a new baseline recorded with Anthony's approval**,
  because the current baseline is the split plan's parity reference. Do not
  overwrite `baseline/fixed/` without it.
- `npm test` full suite.
- Real browser check at desktop width and 375 px.
