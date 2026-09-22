# Plan Critique

1. **Blocking: Section 1 cannot pass as written.**

   **Evidence:** [plan:84](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:84) requires every source assertion to run unchanged against all `dashboard/lane-planner/*.js`. The external URL assertion at [lane-planner-page.test.js:63](/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-page.test.js:63) would match the legitimate SVG namespace at [team-chart.js:935](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/team-chart.js:935). The native-dialog assertions at [lane-planner-page.test.js:792](/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-page.test.js:792) would match `window.alert()` and `alertDialog` in [dialogs.js:262](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/dialogs.js:262).

   **Concrete fix:** Define an explicit `APP_MODULE_PATHS` list containing only `app.js` and the new split modules. Keep entry-specific assertions on `app.js`, and map each implementation assertion to its owning module instead of concatenating every existing Lane Planner file.

2. **Blocking: The shared-state decision misses two assignments to imported `let` bindings.**

   **Evidence:** [plan:34](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:34) discusses only `state` and the slot counter. Section 3 moves `countdownNodeRefs` into `pool-badges.js`, but `renderTray()` assigns it at [app.js:2297](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:2297). Section 4 moves `applyChartMode()` into `board.js`, but it assigns the app-owned `chartMode` at [app.js:3336](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:3336). Imported bindings are read-only, so these paths will throw when executed. `node --check` will not prove that the assignments are legal.

   **Concrete fix:** Add exact ownership and setter decisions before implementation. Put `countdownNodeRefs` behind `setCountdownNodeRefs(refs)`. Move `chartMode`, `chartInstance`, their getters, and their test setter into `board.js`, then have `boot()` call the board-owned chart setter. Add these substitutions to the checker allowlist.

3. **Blocking: The proposed `state.js` and `layout.js` boundary creates a top-level evaluation cycle.**

   **Evidence:** `state.js` will call imported `makeTeam()` while constructing state at [app.js:1118](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1118) and [app.js:1134](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1134). `makeTeam()` is assigned to `layout.js` at [app.js:50](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:50), while layout functions read imported `state` at [app.js:1512](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1512). This directly contradicts [plan:35](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:35), which permits cyclic calls only at run time. Depending on import order, the call can reach a `const` or imported dependency before its module body has initialized it.

   **Concrete fix:** Create an acyclic `teams.js` containing lines 23 through 160. Both `state.js` and `layout.js` may import it, while `teams.js` must not import either. Add a dependency graph and require that no strongly connected component performs an imported binding read or call during module evaluation.

4. **Blocking: Splitting state breaks the tests' stated isolation mechanism.**

   **Evidence:** `freshApp()` cache-busts only the entry URL at [lane-planner-page.test.js:598](/Users/anthony/Projects/ai-usage-dashboard/tests/lane-planner-page.test.js:598), explicitly so each test receives fresh state. After the split, static imports such as `./state.js` retain the same URL and remain cached across every `app.js?t=...` import. Mutable state includes `state` at [app.js:1068](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1068), `nextSlotSeq` at [app.js:1082](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1082), mock layouts at [app.js:939](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:939), countdown state at [app.js:2077](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:2077), and `touchGhost` at [app.js:2310](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:2310).

   **Concrete fix:** Settle one isolation design in Section 1. Either load a uniquely copied complete module graph for each test, or add one test-only reset facade that resets every mutable module binding. Do not claim that root query-string cache busting still supplies fresh state.

5. **Blocking: The proposed checker cannot use the stated all-files name search.**

   **Evidence:** [plan:85](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:85) says every baseline declaration must occur exactly once across `dashboard/lane-planner/*.js`. Names already collide before the split: `TEAM_DEFAULTS` and `makeTeam` appear in [catalog.js:198](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/catalog.js:198) and [app.js:24](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:24); `parsePlanTeams` appears in [generator.js:1268](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/generator.js:1268) and [app.js:113](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:113).

   **Concrete fix:** Give the checker the explicit split-module manifest, excluding existing peer modules. Track each declaration by baseline source location, declaration kind, name, and expected destination, not by name alone.

6. **Blocking: The checker would miss several careless moves that change behavior.**

   **Evidence:** The checker covers functions and `const` declarations only at [plan:85](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:85). It would not protect the initial state assignment at [app.js:1118](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1118), the global Escape listener at [app.js:4892](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:4892), mutable `let` initializers, or the `boot()` call at [app.js:5062](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:5062). Blind whitespace normalization can also hide behavior changes inside the multiline template literal beginning at [app.js:832](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:832).

   **Concrete fix:** Use a JavaScript parser and compare token or AST spans while preserving literal values. Include all top-level declarations, assignments, expression statements, event registrations, imports, exports, and the boot invocation. Add adversarial fixtures for a deleted listener, deleted boot call, changed state default, changed template whitespace, missing re-export, duplicate declaration, and one allowed setter substitution.

7. **Should-fix: The plan's top-level side-effect model is factually incorrect.**

   **Evidence:** [plan:35](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:35) says only `boot()` starts work. Before boot, the module performs dynamic imports at [app.js:163](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:163), reads `window.location` at [app.js:1000](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1000), constructs state through function calls at [app.js:1116](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1116), and installs a document listener at [app.js:4892](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:4892).

   **Concrete fix:** Replace the inaccurate rule with an explicit inventory of permitted evaluation-time effects. Add a module-link smoke test that imports a cold graph with instrumented `document`, `window`, timers, and dynamic imports, then verifies the exact effects before and after boot.

8. **Should-fix: The line ranges describe locations, not executable module contracts.**

   **Evidence:** The state range silently includes the shared `slotRegistry` at [app.js:1202](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:1202). The board range reads entry-owned chart state at [app.js:3323](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:3323). The assign, tray, slot, warnings, and board ranges call each other in both directions, for example [app.js:2118](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:2118), [app.js:2273](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:2273), and [app.js:3372](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:3372). No section lists the imports, exports, mutable writes, or expected cycles an executor must produce.

   **Concrete fix:** Add a per-module contract table with owned declarations, imports, exports, mutable writes, top-level evaluation, and permitted cycles. For a pure-motion pass, consider keeping the tightly coupled assign, tray, slot, and board group in one module instead of creating four mutually recursive modules.

9. **Should-fix: Public export compatibility has no enforceable manifest.**

   **Evidence:** [plan:13](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:13) promises every existing export, but the API is split between inline exports and the block at [app.js:5072](/Users/anthony/Projects/ai-usage-dashboard/dashboard/lane-planner/app.js:5072). Neither the checker nor acceptance criteria list the required names. `node --check` validates syntax, not whether a re-export resolves to the correct declaration.

   **Concrete fix:** Record the exact expected `Object.keys(await import(appUrl))` list in Section 1. Test equality after every section and call representative exports through `app.js`, ensuring the facade preserves live bindings such as `state`.

10. **Should-fix: Several acceptance criteria are subjective or non-reproducible.**

   **Evidence:** “roughly” reduced line counts appear at [plan:101](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:101) and [plan:114](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:114). “Screenshots match” at [plan:127](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:127) specifies no URL mode, viewport height, browser, scale, data fixture, filenames, comparison method, or tolerance. Live provider status and countdowns make screenshots nondeterministic.

   **Concrete fix:** Use `?mock=1`, fixed viewport dimensions, fixed clock/status fixtures, named screenshot files, and an explicit pixel-diff threshold. Replace approximate shrink targets with exact maximum line counts or remove them as gates. Add scripted keyboard, dialog, drag, touch, preset, write-preview, and chart journeys because still images do not verify “acts the same.”

11. **Should-fix: Rollback is incomplete once later sections have merged.**

   **Evidence:** [plan:14](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:14) says rollback is one `git revert`, while every later section depends on earlier module paths. Reverting Section 2 after Sections 3 or 4 would leave imports and ownership inconsistent. Static responses also lack an explicit cache policy at [http-server.js:82](/Users/anthony/Projects/ai-usage-dashboard/collector/lib/http-server.js:82), so a reload is not a guaranteed module-cache rollback.

   **Concrete fix:** Record a known-good pre-split commit and each merge commit. Specify immediate single-section rollback before the next merge, plus reverse-order cascade rollback after dependent merges. Add a cold-load verification after rollback and either serve static modules with `Cache-Control: no-store` or document and test an equivalent cache-busting strategy.

12. **Note: Section 1 broadens into unrelated test policy and parser infrastructure.**

   **Evidence:** [plan:84](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:84) broadens app assertions to unrelated Lane Planner modules, while [plan:85](/Users/anthony/Projects/ai-usage-dashboard/docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md:85) requires a nontrivial JavaScript declaration comparator. This is larger than the promised pure code-motion scope and introduces its own parser, normalization, fixture, and maintenance risks.

   **Concrete fix:** Keep the safety net specific to the declared split-module manifest. Use an established parser already available in the toolchain or add a narrowly scoped parser dependency. Defer generic all-file hygiene changes to a separate task.
