# Lane Planner: show failed side writes in the write dialog

Date: 2026-11-04. Review item #5 in `docs/reviews/2026-11-03-review.md`.

**Change.** The write response already listed lane seeds, overrides notes and work orders that
could not be saved (`writeFailures`), but the dialog ignored it. The dialog now lists them in
their own box, and the status line says the plan file was written but other files were not.
A failed record tree script still outranks this message.

**Split checker.** `writeStatusFor` and `initWriteDialog` differ from the c92a186 baseline on
purpose, so `scripts/check-lane-planner-split.allow.json` has two new substitutions for them.
Nothing moved between modules.

**Reference screenshots.** The new box is hidden unless something fails, and the in-page mock
never reports a failure, so the box does not appear in the reference journeys. The journey
comparison on the Mac (2026-11-04) passed 7 of 7 journeys and 10 of 10 screenshots, with the same
result as `main`. The reference set was not touched.
