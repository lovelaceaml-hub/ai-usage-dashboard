# Handoff: read this first (updated 2026-10-06, Sol 6.1 is the current Sol)

## November 23, 2026: live Antigravity quota restored

Antigravity 2.34 stopped exposing the process argument used by the collector's older
desktop integration. The collector now falls back to the signed-in Antigravity CLI's
documented quota panel and status line, with a five-minute refresh interval. It reads only
the four account quota buckets and the plan, uses temporary session preferences, and
submits the built-in command only after the CLI identifies it as a quota command.
Weekly usage from this source appears as unattributed when it moves.

The existing collector returned all four live windows at startup and refreshed them again
automatically five minutes later. The Gemini windows showed 4% used for five hours and 27%
used for the week. The dashboard displayed all four windows at desktop and phone widths.
The menu bar app consumes the same status file and required no rebuild. The 64 focused
tests passed and the database quick check returned ok.

## November 17, 2026: hover details per service

Anthony requested details for the specific icon under the pointer. Each ring now has its own native AppKit tooltip rectangle, sharing the existing click boundaries and centered image inset. Hover text contains only that provider's current usage windows, resets and source freshness, plus verified current-month Copilot credit consumption and balance. Expired, stale, suspect or refused windows remain unavailable.

The whole-strip tooltip is removed. Tooltip text owners are retained because AppKit holds owners weakly. Regions are installed after status-button layout and refreshed with the existing status refresh, with no new watcher, mouse polling, popup alerts or app launches. Normal click and right-click handling are unchanged. Focused native fixtures cover all four hover targets, text ownership across refresh, provider isolation and unavailable credit/usage data. The manual cloud toolbar workflow compiles the new helper with those selected fixtures.

Implementation follows [Apple's tooltip-region API](https://developer.apple.com/documentation/appkit/nsview/addtooltip(_:owner:userdata:)). Copilot Luna returned no findings. [Cloud attempt 44162874914](https://github.com/lovelaceaml-hub/ai-usage-dashboard/actions/runs/44162874914) was blocked before starting by the existing Actions budget; no budget or account setting was changed. The focused native quota, card, click-target and hover fixtures passed locally, including owner refresh, isolation, stale data and expired credits. The signed arm64 app compiled and was installed with a matching binary hash. Only this app was replaced, with its previous bundle kept for rollback. The database quick_check returned ok, and the collector was not restarted. No full suite ran.

Local fallback ran at nice 19 and background task priority, starting with load 9.44. The build script now caps Swift build workers at two by default (`AI_USAGE_BUILD_JOBS` can override). macOS 27.2 rejected the first background launch with a managed launch-constraint signature mismatch. Refreshing only the existing `com.anthony.ai-usage-app` job with bootout/bootstrap of its unchanged plist resolved this; code-signing protections remain enabled. Both app and collector are running. Native menu inspection remains unavailable through the Mac UI tool; behavior is covered by the focused AppKit fixtures.

## November 17, 2026: restore visible rings and direct app clicks

Anthony confirmed the four-card menu works after restart, then requested the old always-visible symbols and click-to-open behavior. This supersedes the earlier lone AI indicator design. The menu bar now keeps four compact lettered usage rings in the order C (Claude), X (Codex), P (Copilot), A (Antigravity). Normal click opens the matching app. Copilot opens https://github.com/copilot because no Copilot desktop app is installed. Right-click or Control-click retains the four compact cards, details, refresh and dashboard access. Keyboard or accessibility activation also opens the detail menu.

The rings use the corrected current quota selection. Missing, expired, suspect, stale or refused readings stay unknown, with a gray ring. The existing pets, notifications, database and Lane Planner are preserved. Click targets account for AppKit's centered image inset, with focused four-provider hit-target fixtures. [Cloud build 44159818714](https://github.com/lovelaceaml-hub/ai-usage-dashboard/actions/runs/44159818714) passed all 80 selected Node checks, the Swift quota/card/hit-target fixtures and the arm64 build. That exact signed binary is installed and running under the existing app LaunchAgent. The collector remains healthy without a restart. Database quick_check returned ok. The full reinstall script and full suite were not run. Previous app bundles are preserved in the chat work folder for rollback.

Copilot Luna reviewed the restoration. Its finding, a missing Claude sign-in action, was fixed in Claude details before the final cloud build. All three native app bundle targets resolve to installed apps; Copilot opens its supported web app. A bounded Hydrogen readiness check returned AGY_READY with SUCCESS after restart. This verifies current sign-in and model access, not remaining quota. Expired Antigravity readings remain unknown. Native UI automation is still unable to inspect the background menu; the user confirmed the preceding four-card menu works, and the new ring layout and click targets passed focused native fixtures.

Post-restart checks before the ring restoration: app and collector both returned automatically; authorized Copilot billing showed about 5,718 of 7,000 credits remaining, reset November 30 at 4 PM Pacific. Desktop and 390-point phone dashboard checks passed, with four cards, no horizontal overflow and functional tab arrow/Home keys. Antigravity's cached expired readings correctly rendered as unknown. The user confirmed the native menu and detail navigation worked. Native automated inspection still times out for this background app.

## Restart checkpoint, November 16, 2026

Anthony requested a stopping point before restarting the laptop. Local work has stopped. The running app and collector are healthy, with authorized Copilot billing and the four-provider dashboard live. Source changes through `6397d05` are pushed. [Cloud toolbar build 43992013109](https://github.com/lovelaceaml-hub/ai-usage-dashboard/actions/runs/43992013109) passed, including focused checks and the arm64 build. No full suite ran.

Final local native fixtures passed for quota safety, decoding compatibility, multi-pool selection, monthly reset date wording, 340-point compact-card bounds, accessible labels and stale states. The latest built app differs from the installed app only by the final distant-reset date wording correction. Install that final build and relaunch only AI Usage after the laptop is back. Do not run the full reinstall script. Original rollback app remains in the chat work folder noted below. Native menu visual and keyboard walkthrough remains unverified because the Mac UI tool timed out for the background app. Dashboard desktop, narrow layout and keyboard checks passed.

Resume from this checkpoint, verify the live app/collector after restart, replace the app with the final local or successful cloud build, and complete native interaction verification if the UI tool permits. Preserve the database, desktop sheep, notification settings and unrelated changes. Shared routing now uses Hydrogen medium routinely, Argon for harder work and Flash as fallback, with Copilot first for low-plan overflow. Standalone Gemini CLI is removed.

## November 16, 2026: compact toolbar and Copilot billing

The current release adds a single AI menu indicator and four compact cards: Claude, Codex, Copilot and Antigravity. Each card identifies usage, a verified next reset and source freshness. Secondary windows, model details and provider links are in keyboard-selectable native submenus. The three existing desktop sheep and notification preferences are preserved. Lane Planner files and layout were not changed.

Copilot personal billing is authorized through the existing GitHub CLI keyring login with Anthony's approved `user` permission. Usage polls every ten minutes. November's 7,000-credit included allowance was verified in the account page; later unverified months display consumption without an invented balance. Missing permission displays Connect billing. Additional paid usage remains disabled. See [Data Sources](DATA-SOURCES.md) and [Status Contract](STATUS-CONTRACT.md).

Antigravity's supported model catalog now includes Hydrogen, Argon and Flash, separately from quota readings. Automatic delegation uses Hydrogen medium for routine tasks, Argon for harder analysis, and Flash as fallback. Current availability does not authorize disallowed models. Standalone Gemini CLI 0.53.1 was removed from Node 24.18.0. `gemini` is absent from PATH, `agy models` works, and the shared instructions, credentials, API keys and history remain intact.

Validation: 80 focused Node checks passed for billing arithmetic, malformed reports, missing access, period rollover, model labels, stale data and status compatibility. Native quota and status fixtures passed. A Copilot Luna review identified the Gemini multi-pool headline issue, now corrected to use the most restrictive current Gemini pool and never another model family. No full suite was run. Database quick_check returned ok. The app compiled for arm64 and passed codesign verification. Desktop and 390-point phone dashboard checks passed, including tab keyboard navigation and the live Copilot billing link.

Only the app and collector were replaced/relaunched. The database remains in place. The previous app is preserved for rollback in the chat's `work/rollback-2026-11-16/AI Usage.app`. The full reinstall script was not used. Mac UI automation times out for the background menu-bar app, so a visual native menu walkthrough is still unverified. Quota decoding and compact-card checks cover the parts available without native menu access. The dashboard was visually checked.

Cloud build attempt [43988701244](https://github.com/lovelaceaml-hub/ai-usage-dashboard/actions/runs/43988701244) was canceled before execution because the runner configuration was unsupported. The manual-only toolbar workflow now uses the current macOS runner and explicitly builds arm64. Local Swift work was throttled at nice 19 and background task priority, with load below 50. No new watcher, alert, pet, subscription change or paid API fallback was added.


> **Newest first (2026-11-04, open review items, merged as PR 4; the live collector and menu bar need a restart and rebuild to pick it up):** one shared request check (`collector/lib/request-guard.js`), the Lane Planner write dialog now lists files that could not be saved, leftover temp files in `data/` are cleared when the collector starts, one shared way to find Node (`scripts/lib/find-node.sh`, needs 22.13 or newer), one shared Keychain list reader (`collector/lib/keychain-dump.js`, `scripts/keychain-candidates.mjs`), the menu bar reads its files off the main thread on the 30-second timer, and the long Lane Planner write step is split into smaller steps. **Lane Planner journey comparison:** run on the Mac on 2026-11-04 at ac7f464: 7 of 7 journeys and 10 of 10 screenshots pass the script's limit. The 5 phone shots differ by 0 pixels. The 5 desktop shots differ by 266 to 276 pixels, so the project's stricter bar of 0 is not met, but the same run on `main` (fbc6eed) produced byte-for-byte the same pixels and journeys, so this branch adds no difference. The cause is the reviewer card name in the October reference (GPT-6 Sol, now GPT-6.1 Sol), already noted on 2026-10-06. No new reference was recorded. **After merging:** restart the collector and rebuild the menu bar app. Details are in the review doc. The Antigravity card showing no percentage is not a bug: the Antigravity app has been closed since Oct 31, so there is no current reading.

> **Newest first (2026-11-03, whole-repo review):** see [reviews/2026-11-03-review.md](reviews/2026-11-03-review.md). **Every collector `/api/*` route now checks the Host header** (same allowlist as Lane Planner and Results). **Before the next collector restart after pulling this**, check the host the iPhone widget calls (`phone/ai-usage-config.local.json`): if it is not `127.0.0.1`, `localhost` or the Tailscale name with port 8990, add it to `config.lanePlanner.allowedHosts`, or the widget gets a 403. The review PR escaped the History session table, set `engines.node` to `>=22.13.0`, corrected several docs, and added cloud-ready pieces that nothing on the Mac uses yet: a quota-only snapshot (`collector/lib/public-snapshot.js`, `scripts/export-public-snapshot.mjs`) and a manual-only GitHub Actions check (`.github/workflows/checks.yml`, no schedule).

> **Newest first (2026-10-06, Sol 6.1):** Anthony asked to switch everything from `gpt-6-sol` to `gpt-6.1-sol` after the dashboard showed GPT-6 Sol ahead. The tracking was correct: Codex's own default was already `gpt-6.1-sol`, but Claude's skills (`codex-dispatch`, `steps`, `lane-handoff`, `finish-and-verify`) and `~/.claude/scripts/pool-preflight.mjs` still named `gpt-6-sol`, so every Claude dispatched review ran on it (39 runs on 2026-10-06 from one OM Revenue Cycle Management chat). Now the Lane Planner's current reviewer card is `gpt-6.1-sol` (label GPT-6.1 Sol), `gpt-6-sol` is a retired card so old plans still load with a warning, and `config/config.json` uses `gpt-6.1-sol` in the Advisor ladder and model weights (the `gpt-6-sol` weight stays for past usage). Suite 918 of 918; journeys 7 of 7 and screenshots 10 of 10 pass (the reference shows about 340 differing pixels before this change from live countdowns, about 620 after because of the longer label; no new reference recorded).

> **Newest first (2026-10-02, Results tab plan complete and live):** the dashboard has a seventh tab, **Results** (`dashboard/tabs/results.js`, data from `GET /api/results` in `collector/results/`). It shows success, time and cost per model and effort for helper runs in the shared ledger, plus everyday chats, with editable plan prices (`PUT /api/results/prices`, stored in `data/subscription-prices.json`). Every rule behind the numbers is in [DATA-SOURCES.md](DATA-SOURCES.md) under "Helper-run usage log and the Results tab". No project is hidden (Anthony, 2026-10-02).
>
> - **Lane Planner:** carries only today's models (Opus 5.5, GPT-6 Luna, Sol and Astra, Gemini 3.8 Flash) with track-record badges. Retired ids stay findable with `retired: true` for saved plans and for `~/.claude/scripts/pool-preflight.mjs`.
> - **New reference set:** its journeys bar now compares against `docs/runs/2026-10-results-tab/baseline/fixed/` (approved; see `docs/runs/2026-10-results-tab/decisions/lane-planner-new-baseline.md`).
> - **Advisor:** never recommends a non-Opus Claude model. It reclassified all stored advice once on startup (meta key `advisor_rules_version`).
> - **Suite:** 918 tests.
> - **Run record:** `docs/runs/2026-10-results-tab/INDEX.md`.
>
> Known limits:
> - Claude helpers that share a parent session with unlogged subagents, and the old workflow helpers, are upper-bound costs.
> - Per-agent Claude usage would need the collector to tag events with the agent id.
> - A cold 90-day request on live data holds the collector for about 0.7 to 0.8 s (30 days about 0.1 s), so results are cached for 10 minutes and saving prices clears the cache. Each fresh computation logs `results: computed N days in X ms` to `data/launchd-collector.log`.
>   - 2026-10-02 speed-up: chats read the covering index `idx_events_results` (in `collector/lib/schema.sql`, created on collector start) with `INDEXED BY`, so SQLite streams it in GROUP BY order with no table lookups or sort. Full JSON for 7, 30 and 90 days was byte-identical before and after on a copy of the live database. Live cold 90 days went from 6.4 s (earlier 7 to 11 s) to 1.8 to 3.5 s, then to about 0.8 s once the collector ran at normal priority (next line).
>   - What is left is macOS, not the query: the collector LaunchAgent has `ProcessType` `Background` (`scripts/launchd/com.anthony.ai-usage-collector.plist.template`), which keeps it on the slow cores with throttled disk reads. The same 90-day computation takes about 0.2 s at normal priority and 3 to 8 s under the background policy (`taskpolicy -b`). Anthony approved `Standard` on 2026-10-02: the template and the installed plist both say `Standard` now (the claude-refresh agent stays `Background`). A ProcessType change needs `launchctl bootout` and `bootstrap` of the agent, not just `kickstart`.
> - Most older ledger rows have no effort recorded. Badges fall back to the "all efforts" record.

> **Newest first (2026-09-09, Wave 3 complete: Teams and the team chart):** the Teams model, the chart module and the page wiring shipped together and passed their completion review at 22c9e27. A plan's lanes can be grouped into teams; the chart view draws the orchestrator, each team and its lane cards, and a lane is moved by clicking or tapping a card, or focusing it and pressing Enter, and choosing a destination from the menu. There is no drag path: SVG elements cannot carry a browser drag, so the attribute that suggested one was removed rather than left to fail silently. The generator reads and writes a `## Teams` section, and every write outside that section is byte for byte unchanged and byte stable on a second write. Derived team ids are capped at 40 characters so a long team name survives a write and read cycle unchanged. `parsePlanLanes` returns the teams it parses, so `layoutFromParsedPlan` over it keeps real teams instead of synthesizing an all-lanes team. The chart re-measures its container through a debounced ResizeObserver, with a window resize fallback, and `destroy()` tears down the observer, the listener and the timer. Suite: 776 tests passing (`npm test`); verify-all 5 of 5 against baseline b7f4685. Nine rounds of completion review were run; the last returned PASS with no findings. Two deliberate non-defects recorded there: any full re-render, including the once a minute status poll, closes an open move menu and returns focus to its lane card, and the move menu renders at the chart card's top left rather than beside the lane card, which is placement taste and a candidate for a later wave. See the run record at /Users/anthony/Projects/docs/runs/2026-09-07-lane-planner-wave3/INDEX.md.

> **Newest first (2026-09-07, Wave 3 Lane 3: Page wiring, teams strip, view toggle):** The Lane Planner page now includes the top header view toggle (Board vs Chart), an interactive Teams strip, and layout migration to schemaVersion 2. The view toggle (`#view-toggle-board`, `#view-toggle-chart`) toggles between the column board (`#lane-board`) and the team chart view (`#team-chart-container`), persisting the user's choice in localStorage under `ai-usage-dashboard:lane-planner-view` (`board` by default). The Teams strip renders team cards above the model tray with all settled fields: team name, mandate, reviewer (model and effort), loop settings (max rounds, judge model and effort, stop condition), delete button (disabled when only one team remains; deleting a team safely moves its assigned lanes to the first remaining team), and live team warnings with Keep anyway buttons. Each slot and integration card has a Team selector dropdown. Loading an older layout, preset, or imported plan automatically migrates it via `migrateLayout(layout)` to schemaVersion 2 with valid teamId assignments for every lane. When importing a plan with `loadPlanIntoBoard`, the default run tree path is automatically updated in `#run-tree-path-input` and the run view instance (carried wave 2 fix a). All five main header controls (`#layouts-menu-btn`, `#open-write-dialog-btn`, `#copy-kickoff-btn`, `#run-tree-path-input`, `#run-view-refresh-btn`) have a 32 px minimum height touch target generally and inside the 640 px mobile viewport media query (carried wave 2 fix b). Chart view now has a keyboard-reachable Planned / Live control that defaults to Planned and is not persisted. Team cards expose Hands to and Depends on checkboxes, fill the shared loop stop text when a judge is first selected, and keep each generated team id stable after renaming. Verified with 146 tests passing from `node --test tests/lane-planner-page.test.js`; `node --check dashboard/lane-planner/app.js` also passes.

> **Newest first (2026-09-07, Pool Reset Rule):** poolStateFor in dashboard/lane-planner/rules.js now returns `lapsed: true` with percent 0 for a window carrying expired: true on a provider entry that is fresh (stale false, lastSuccessAt within 10 minutes of status.generatedAt (on Antigravity's cached state_vscdb source that stamp is the read time, not the snapshot's age, so there the probe rule is the only real guard behind a reset), not suspect, not limitReached); every other unreadable case stays unknown. checkLayout raises no pool-unknown or pool-full for a lapsed window, but the partial warning still names a missing sibling window (today the Gemini weekly window is absent on the cached Antigravity source). The preflight script pool-preflight.mjs prints `reset (lapsed <key>, resets recorded <stamp>)` and refuses reset when status.json is more than 10 minutes behind the wall clock. The cached Antigravity snapshot does not record spending made through the agy CLI, so the probe rule still applies before a batch. Lane L4's commit the same day (collector/providers/claude.js) adds a 15-minute retry to the collector's Claude login lookup, with neutral mid-refresh wording that gives way to the normal sign-in alert after an hour, or sooner once the refresh helper confirms the login is gone. See the run record at /Users/anthony/Projects/docs/runs/2026-09-07-pool-reset-rule/INDEX.md.

> **Newest first (2026-09-06, follow-up wave, retraction): all five of the 2026-09-05
> "Known open items" below (F1 to F5: saved layouts drop empty slots on reload, keyboard
> focus drops to body after Keep anyway or slot remove, update mode replaces hand-written
> fallback and Agents lines with placeholders, the slot remove button and hygiene input
> under 32 px on the phone, owned paths typed for an existing lane in update mode ignored
> without a hint) shipped in the follow-up wave; none of them is still open.**

> **Newest first (2026-09-06, Wave 2 Lane 3, corrected): the Lane Planner gained a
> read-only run route and run view module, mounted beneath the plan preview by the page
> itself (that mounting lands with Lane 2).** The collector exposes
> `GET /api/lane-planner/run?path=<runTreePath>`, protected by the read guard (Host check
> and cross-site request blocking) and path fencing (must resolve inside allowed roots
> and end in a `runs/<id>` folder). It parses lane front matter with the exact rules from
> `lane-board.mjs` (id from the `lane:` key only, never a made-up `id:` key; state
> compared case-insensitively after trim, reported lowercase; one outer pair of double
> quotes stripped, a single-quoted value left untouched), parses event log file names
> into `{ file, stamp, laneId, title }` (`laneId` only ever set from a real `L<digits>`
> segment, never the first hyphen-delimited word), and prefers each log file's own first
> `# heading` for `title` when the file can be read, falling back to the filename-derived
> title otherwise. It extracts the published lane board link from `INDEX.md` in either
> its plain `Lane board: <url>` or real bulleted `- Lane board: <url> (note)` form,
> reporting it only when it parses as an https URL. Every path read is re-checked with
> `isInsideDir` against the resolved run tree, only `*.md` files are opened, and the
> response caps at 50 lane files, 200 log file names, and 256 KB read per file, reporting
> `truncated: true` when any cap applies. Missing `lanes/` returns 404 JSON, and
> malformed front matter marks the lane state as `unknown` with a warning.
> The accompanying frontend module `dashboard/lane-planner/run-view.js` exports
> `mountRunView(container, { fetchJson, defaultRunTreePath })` (the default run tree path
> may be `null`, in which case it falls back to `<targetDocsDir>/runs/<planId>` read from
> the page's own inputs). Every dynamic value (lane title, model, log title, board URL,
> error text) is written through `textContent` on elements the module builds itself with
> `document.createElement`; it never assigns run-tree data to `.innerHTML`, so a lane or
> log title containing markup always renders as inert text. It renders a run picker, a
> Refresh button with a 60-second auto-refresh while visible, a lane strip with state
> cards (planned, running, landed, reviewed, merged, deployed, blocked), the last ten log
> event titles (newest first), and the board link, whose anchor is created only for an
> https URL. It ships its own scoped styles (every class prefixed `lp-run-`) via one
> injected `<style>` element, never touching `style.css`. All formatting helpers run in
> plain Node without a DOM, and the layout stacks cleanly at 375 px width.

> **Newest first (2026-09-06): the Lane Planner's write endpoint now writes one work
> order per lane on every save, and a landing-review finding hardened the path it writes
> to.** When the shared generator module exposes a `renderWorkOrder` export,
> `handleWrite` in `collector/lib/lane-planner-api.js` calls it for every lane in the
> layout and writes the result to `orders/<lane id>.md` inside that plan's run tree (for
> example `orders/L3.md`), atomically, refreshing the file on every save as long as its
> first line is still the generator's `ORDER_MARKER`, and leaving it completely untouched
> (reported in the write response's `ordersSkipped` array instead of `written`) the moment
> Anthony hand-edits an order and deletes that marker line, since that deletion is what
> tells the write endpoint to stop touching the file.
> Orders are attempted only after the record tree script exits 0; a non-zero exit skips
> them entirely and says so as its own `scriptWarnings` line. `layout.lanes[].id` must
> match `^L[0-9]+$` (validated on both preview and write, before the script ever runs)
> so a lane id can never carry a path separator or a `..` segment; a fresh reviewer
> reproduced a path-traversal write using a crafted id before this landed, and every
> order and lane-seed path is now also checked against its own directory right before
> the write as a second, independent layer. A generator built without the
> `renderWorkOrder` export still writes the plan exactly as before, with no orders folder and no
> error.

> **Newest first (2026-09-05): a Lane Planner page was added to this dashboard.** It lets
> Anthony lay out a parallel work plan by dragging model cards onto writer, reviewer,
> critic, and researcher slots, set counts with plus and minus steppers, pick an effort per
> filled slot, and then write the finished plan file (new plan or a surgical update to an
> existing one) plus its record tree, all from a page served by this same collector at
> http://127.0.0.1:8990/lane-planner on the Mac and
> https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990/lane-planner on the phone. Three
> shared modules, `dashboard/lane-planner/catalog.js`, `rules.js`, and `generator.js`,
> back both the on-screen warnings and the file the server actually writes, so the two
> can't drift apart. Saved layouts live at
> `/Users/anthony/Projects/ai-usage-dashboard/data/lane-layouts.json`, local to this Mac
> only. The server-side write endpoint is fenced: it only writes under
> `/Users/anthony/Projects/docs/` or one other project's `docs/` folder, and it refuses to
> overwrite an existing file unless the request proves it saw that file's current
> contents first. Full detail is in the User Manual's "Lane Planner" section at
> `/Users/anthony/Projects/ai-usage-dashboard/docs/USER-MANUAL.md`, the architecture note
> in `/Users/anthony/Projects/ai-usage-dashboard/docs/CREATION-GUIDE.md`, and the plan at
> `/Users/anthony/Projects/docs/PLAN-lane-planner.md`. **To verify:** open the page above,
> run through the six steps in the User Manual on a real layout, confirm the preview text
> matches what gets written, and run `npm test` in
> `/Users/anthony/Projects/ai-usage-dashboard` to confirm the full suite still passes. **Known open items (accepted by Anthony on 2026-09-05, follow-up lanes F1 to F5 in the plan):** saved layouts drop empty slots on reload; keyboard focus drops to body after Keep anyway or slot remove; update mode replaces hand-written fallback and Agents lines with placeholders; the slot remove button and hygiene input are under 32 px on the phone; owned paths typed for an existing lane in update mode are ignored by design without a hint.

> **Newest first (2026-09-03): Antigravity's numbers were stale, and its weekly limits
> were missing entirely.** Two separate causes. Antigravity 2.12 renamed its language
> server from `language_server_macos` to plain `language_server`, so process discovery
> found nothing on every poll and silently fell back to the cached `state.vscdb`
> snapshot, which sat almost three hours behind reality (it reported the Gemini 5-hour
> pool at 3% used while every Gemini call was being refused). Separately, `GetUserStatus`
> only ever carried the 5-hour buckets, which is why the 2026-08-21 review correctly
> removed the weekly bars as unsourced. The weekly limits do have a source: the
> `RetrieveUserQuotaSummary` RPC on the same local port, which is what the IDE's own
> limits panel reads. The provider now matches the binary by name at a path boundary,
> tries every Antigravity language-server candidate, and takes its windows from that RPC,
> falling back to the old 5-hour-only path when it is unavailable. Live verification
> against the IDE's own panel: Gemini 5-hour 100% used, Gemini weekly 17% used,
> Claude/GPT 5-hour 0% used, Claude/GPT weekly 45% used, all four resets matching.
> **All 299 tests pass.** A separate stale `claude-auth-recovery` expectation surfaced
> during this work and was cleared in its own commit: the refresher had been calling a
> perfectly good Claude sign-in "expired" and pointing Anthony at `/login`, and its test
> still expected that wording.

> **Same day, second half: Antigravity now has a "This week by model" list.** Anthony
> asked for the one thing Claude and Codex have that Antigravity lacked. Antigravity
> publishes no token counts, and its local trajectory store keeps only the last couple of
> conversations, so a token breakdown is genuinely impossible. Anthony chose the sampled
> alternative: each poll compares every weekly pool's exact `remainingFraction` with the
> previous reading and credits the drop to the model the IDE has selected. It is an
> attribution, not a per-request measurement, and everything about it is built to say so.
> A drop is credited only when the selected model really draws on the pool that moved;
> movement under 0.05 percentage points is treated as provider rounding; a new weekly
> reset re-baselines rather than counting the refill as usage; and whatever cannot be
> placed shows as its own "Not attributed" row. New tables
> `antigravity_quota_attribution` and `antigravity_quota_cursor`; the status field is
> `weeklyModels[].weeklyPercent` instead of `tokens`. The menu-bar card and the
> Antigravity dashboard tab both render it, so the app was rebuilt and reinstalled via
> `scripts/install.sh`. The list starts empty and fills in as the pools move. Suite 299/299.


> **Newest first (2026-08-21): Claude's current structured limits are now parsed
> honestly.** The OAuth response added a `limits[]` list and also carried an internal
> `nimbus_quill` object. The dashboard had exposed that internal key while inventing a 0%
> Weekly Fable row; the real scoped Fable entry was 100%. The collector now maps the
> account-wide session/weekly entries and recognized friendly scoped models, ignores
> undocumented internal buckets, and never creates Fable when it is absent. The same
> whole-app review removed fabricated Antigravity weekly windows, labeled Codex Spark's
> reported 300-minute window as 5-hour, hid the old fabricated chart series without
> deleting the audit rows, and added standard arrow/Home/End keyboard navigation to the
> main tabs. Live collector verification showed Claude 5-hour 60%, Weekly 68%, Weekly
> Fable 100%; Codex Weekly 4% and 5-hour Spark 0%. A fresh Terra review found history
> provenance and Antigravity grouping edge cases; all were corrected and re-reviewed with
> no actionable regression remaining. **278 tests pass.**

> **Newest first (2026-08-10): false Codex reset-dialog loop fixed.** The ChatGPT
> usage endpoint reports an unused GPT-5.3 Codex Spark allowance as a rolling “resets in
> one week” estimate. The old every-rollover detector mistook each poll-driven movement
> for a reset and queued 49 dialogs. `checkEveryWindowResets()` now requires a substantial
> advance when a provider gives the actual window length and re-bases a rolling estimate.
> The 49 false pending dialogs and 16 duplicate dashboard-queue entries were cleared; the
> current readings are Claude OAuth, Codex/ChatGPT WHAM, and Antigravity’s local IDE
> cache. **266 tests pass.**
> Reset pings were then disabled entirely at Anthony's request after the already-loaded
> Heads Up app continued presenting old dialogs; usage collection is unaffected.

> **Newest first (2026-08-07, eighteenth session): the OAuth path was never gone — a
> duplicate Keychain item was hiding the login, and Claude is live again.**
>
> **A Keychain service name does not identify one item.** Claude Code keeps its login
> under service `Claude Code-credentials`, **account `anthony`**. On 2026-08-05 20:20 PDT
> an MCP OAuth flow created a **second item under that same service name, account
> `unknown`**, holding only `mcpOAuth`. `security find-generic-password -s <service> -w`
> returns exactly one match — and it returned the MCP-only one. Every lookup in this repo
> used `-s` with no `-a`, so the app concluded the login had vanished, fell back to the
> statusline snapshot, and froze Claude's weekly figure at 26% while the truth was 37%.
> It also produced a bug report against Claude Code that was **wrong**; see
> `data/anthropic-keychain-bug-report.md`, now rewritten as the corrected post-mortem.
>
> The seventeenth session's conclusion above this — "the OAuth path is gone for good",
> "all 54 siblings hold only `mcpOAuth`" — was a **misdiagnosis**. The siblings really do
> hold only MCP tokens; the mistake was never checking the *accounts* under the main
> service name. The login was there the whole time, valid, refreshing normally.
>
> What now protects it: `listKeychainEntries()` in `collector/main.js` returns
> `{service, account}` **pairs** (a `Set` of names made the duplicate literally
> invisible); `readKeychain(service, account)` passes `-a`; `resolveOauth()` in
> `collector/providers/claude.js` ranks candidates via `rankKeychainCandidates()` — exact
> service before hashed siblings, `$USER`'s account before any other — so the right entry
> is found in the first read or two rather than by opening all 56. `claude_creds()` in
> `scripts/refresh-claude-auth.sh` does the same for the refresher.
>
> **Do not delete the `unknown` Keychain item to "clean up".** It holds a real MCP server
> token, and the code no longer cares that it exists. **Still true: never "fix" a Claude
> outage by telling Anthony to run `/login` before checking which entry was read.**
> `ProviderError.credentialsUnreadable` still marks a genuinely unreadable login and still
> does NOT set `authFailed` or fire a pop-up; that path is now much harder to reach.
> 2. **Never let the last writer win that snapshot file.** Several Claude Code sessions
> render the statusline at once, each with the numbers *it* last saw, and idle ones
> re-render figures frozen hours ago — the file was flipping between three different
> 5-hour windows every few seconds. `chooseReading()` in `scripts/claude-statusline.js`
> drops readings whose window already ended and keeps the higher number inside one window
> (usage only rises). Also fixed: the refresh script had deferred every run since 02:17Z
> because an unreadable expiry made its "nearly dead" test false, which froze
> `claude-auth-state.json` at `authenticated:true`, which silenced the auth alert. Full
> detail in `docs/PROGRESS.md`, seventeenth session. **258 tests, all green.**

> **Newest first (2026-08-06, sixteenth session): Phone & Mobile UI live.** The dashboard remains locally hosted on this Mac (reading local Claude/Codex/Antigravity logs), but is now served to Anthony's phone over Tailscale at **https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990** (`tailscale serve --bg --https=8990 http://127.0.0.1:8990`). The web UI in `dashboard/style.css` was updated with responsive mobile layouts (< 768px): touch-scrollable tab navigation, collapsed single-column grid cards, touch-sized controls, and touch-scrollable session tables. Both `ai-usage-dashboard` and `projects-index` repos updated and pushed to GitHub.

> **(2026-08-05, fifteenth session): "Claude's numbers are gone" has one
> cause.** The Claude Code OAuth session dies and nothing says so — the menu bar just
> shows `–%`. It now fires a Heads Up dialog when `authFailed` first appears and re-nags
> every `notifications.authAlertCooldownHours` (6) until fixed (`checkAuthNotifications`
> in `collector/lib/notify.js`). The instruction everywhere is now the command that
> actually exists: **open Terminal, run `claude`, then type `/login`** — there is no
> `claude login` subcommand, which the old hint wrongly named.
> `scripts/refresh-claude-auth.sh` now checks for a refresh token before trying: empty
> means only a human sign-in can fix it, so it says that instead of burning a CLI call an
> hour. Also un-rotted four `notify-refill` tests that were pinned to a boundary the real
> clock had passed. **239 tests, all green.**
>
> **And the cause, not just the symptom:** Claude's refresh token is single-use and
> rotating, so killing `claude` mid-renewal spends the old token without saving the new
> one — a permanently dead session. Three runs were killed at the old 120s timeout in the
> hours before the outage. The timeout is now 600s, and the refresh no longer boots ~15
> MCP servers it has no use for (`--strict-mcp-config --mcp-config '{"mcpServers":{}}'`).
> **Do not "simplify" that to `--bare`** — `--bare` never reads the Keychain, so it cannot
> refresh anything. Detail in `docs/PROGRESS.md`, fifteenth session.

> **Newest first (2026-07-31, thirteenth session):**
> - **Reset pings are click-OK dialogs now**, not banners. `notifications.delivery` is
>   `"popup"`, handled by `firePopup()` in `notify.js` shelling out to
>   `~/.local/bin/headsup` (sibling project `~/Projects/heads-up`, private repo). Falls
>   back popup → banner queue → osascript. Set `delivery` to `"app"` to go back to banners.
> - **Surprise-refill detection** (`checkSurpriseRefills` + `refill_arm` table) catches a
>   quota top-up that leaves the reset boundary untouched — the rollover check is blind to
>   those because it never reads utilization. Backtested to 0 false positives over 14 days.
> - **The menu bar shows wall-clock reset times.** Second line per window row; the tooltip
>   no longer waits until a window is maxed. No collector change was needed — `status.json`
>   already carried `resetsFriendly`/`resetsCountdown`.
> - **The dashboard flags resets under an hour** with an amber chip and an Overview banner.
> - **Test count 228** (`npm test`), plus 12 Python tests in `~/Projects/heads-up`.
> - Full detail in `docs/PROGRESS.md`, thirteenth session.

> **Current implementation (2026-08-03):** the Codex catalog is now seven independent
> display rows — `GPT-5.6 Sol`, `GPT-5.6 Terra`, `GPT-5.6 Luna`, `GPT-5.5`, `GPT-5.4
> Mini`, `GPT-5.3 Codex Spark`, and `Internal auto review` — with zero-use rows kept
> visible and unknown raw ids kept separate. `turn_metrics` stores effort, native speed
> mode, first-token time, duration, and measured output speed where the provider exposes
> them. The dashboard exposes `/api/performance`, the Claude/Codex tabs show the table,
> and the menu-bar tooltip shows the latest turn. Run `node collector/main.js --backfill`
> after installing this version to replay local history; the guard makes repeat runs
> safe.


> **Fastest correct picture:** this file for the briefing → `docs/PROGRESS.md` for the
> full session-by-session history and gotchas → `docs/DATA-SOURCES.md` for exactly where
> every number comes from → `collector/providers/INTERFACE.md` for the provider contract.
> `docs/PLAN.md` is the ORIGINAL build plan, kept for history only — do not treat it as
> current.

## What this project is

A Mac menu bar widget + local web dashboard showing Anthony's AI subscription usage for
**three providers: Claude ("C"), Codex ("X"), and Antigravity ("A")** — limit percentages,
reset times, per-model detail, history, alerts, and a model advisor. Collector daemon
(Node, zero deps) → `data/status.json` + `data/usage.db` → Swift menu bar app (three
separate menu-bar items, one per provider, each with a ring gauge, and a right-click
card that now also shows a weekly per-model usage breakdown) + dashboard at
http://127.0.0.1:8990 (six tabs: Overview, Claude, Codex, Antigravity, History,
Advisor). **233 tests** (`npm test`, Swift not covered). Private GitHub:
`lovelaceaml-hub/ai-usage-dashboard`.

## Current state (all live and verified on this Mac)

- **Historical eleventh session (2026-07-17, commit `3a267b0`): right-click card gains
  "This week by model."** Below each provider's limit bars, the detail card now shows a
  small usage bar + token count per model for the current weekly period (aligned to that
  provider's weekly reset). The older Sol/Terra/Luna/Mini plus "Other" behavior described
  in that session was superseded by the seven-row independent catalog above; Claude lists
  whichever models it used, biggest first;
  Antigravity's card is unchanged (no per-request stream to break down by model). New
  `status.json` field `providers.<name>.weeklyModels`; new
  `collector/lib/db.js` `weeklyModelTotals` + `status-writer.js` `computeWeeklyModels`;
  Swift `Provider.weeklyModels` + `ProviderCardView` rendering. New
  `tests/weekly-models.test.js`; test count 178 → 184. Full detail in
  `docs/CREATION-GUIDE.md` and `docs/DATA-SOURCES.md`.
- **Phases 0–4 done** (collector, menu bar, design system, dashboard, advisor).
- **Antigravity provider live** (sixth session): reads the IDE's own local language-server
  RPC (`GetUserStatus`; port+csrf discovered via ps/lsof, prefer `--app_data_dir
  antigravity-ide`) with a `state.vscdb` protobuf fallback when the IDE is closed. Two
  ~5-hour quota buckets (all Gemini models share one; Claude + GPT-OSS the other), each
  window carries `models: []` chips. `remainingFraction` = fraction REMAINING (verified
  four ways — do not re-derive). No weekly window exists; no event stream
  (collectEvents empty). Gemini provider stays DISABLED on purpose.
- **"Numbers still wrong" fixes live** (seventh session):
  - Codex: rate_limits is global but per-session files lag — now scans all rollout files
    within `scanHorizonHours` (48) and picks the newest EMBEDDED line timestamp; files
    with no rate_limits yet are skipped, never fatal; "Monthly" label for 43200-min
    windows. No 5-hour window exists for this Plus account (weekly only). Anthony's
    weekly genuinely hit 100% on 2026-07-16 (resets 2026-07-23).
  - Claude: desktop statusline payload froze at 75.0 for 28h with fabricated
    resets_at = capturedAt+3600s. Now `isFabricatedReset()` nulls fake resets;
    status-writer `detectSuspectWindows()` (frozenAfterHours 6 + local events still
    flowing) flags windows `suspect` → "–%" everywhere, excluded from menu bar % and
    alerts; per-provider `hint` tells Anthony to run `claude` once in Terminal (refreshes
    the OAuth token; we NEVER refresh it ourselves). Statusline file now MERGES buckets
    with per-bucket capturedAt — a real weekly (42%) window appeared immediately.
  - Antigravity: added `meta.credits` → "Monthly credits" dashboard section (prompt
    credits ~99% consumed). Deliberately NOT windows (would pin the menu bar and fire
    permanent alerts). **Credits semantics unverified for the g1-pro tier** — a caution
    sentence sits in the UI (provider-detail.js renderAntigravityCredits) until someone
    observes availablePromptCredits decrement after real Antigravity use; then delete it.
- **status.json additions** (all backward-compatible): per-provider `source`, `hint`,
  `credits`; per-window `expired`, `suspect`, `models`, `resetsFriendly`,
  `resetsCountdown`. Full contract now written down in `docs/STATUS-CONTRACT.md` (new
  eighth session) with a shape test (`tests/status-contract.test.js`) so a breaking
  rename fails `npm test` instead of silently breaking the Swift app.
- **Config keys added**: `pollIntervals.antigravityLimitsSec` 60; `providers.antigravity`
  (enabled, staleAfterMin 30); `providers.claude.frozenAfterHours` 6;
  `providers.claude.autoRefresh` `{enabled, intervalHours: 4, cooldownMin: 60}` (eighth
  session, kill-switch for Claude's real-time auto-refresh — see below);
  `providers.codex.scanHorizonHours` 48; `menubar.providerLabels.antigravity` "A".
- **Menu bar redesigned (ninth session, commit `8ea58e2`; refined tenth session, commit
  `bc2c32b`)**: no longer one combined status item — now three separate `NSStatusItem`s
  (Claude, Codex, Antigravity), each showing the provider name plus a ring gauge. As of
  the tenth session, **the ring shows remaining, not used** — it starts full and drains
  as the allowance is used up, colored green above 50% remaining, amber at 50% or less,
  red at 20% or less (Antigravity's ring still uses the Gemini pool). **Claude's ring now
  tracks the 5-hour window specifically** (previously whichever window — 5-hour or
  weekly — was highest). **When a provider's binding window is maxed out (~100% used),
  the item shows a compact countdown to its reset instead of a percentage** (e.g.
  "Claude 4d"), using whichever reset actually gates usage — Weekly if Weekly is maxed,
  else the 5-hour. Left-click opens that provider's own app (Claude.app / ChatGPT desktop
  app for Codex / Antigravity.app, by bundle id); **right-click (or Control-click) now
  shows only that one provider's detail card** (previously showed all three), with usage
  bars + reset pills, Open Dashboard/Refresh now/Quit. Items reorder via ⌘-drag.
  `menubar/Sources/AIUsageMenuBar/MenuRowViews.swift` holds `ProviderCardView` and the
  `RingGauge` drawing code (now with `MenuTheme.remainingColor`); `MenuBuilder.swift`
  manages the three status items, routes clicks via `NSApp.currentEvent`, and now has
  `bindingMaxedWindow` / `compactCountdown` / `rebuildDetailMenu(_:only:)`.
- **New: a "you're good to go" pop-up when a maxed-out limit resets** (tenth session).
  `collector/lib/notify.js` gained `checkResetNotifications`, backed by a new `reset_arm`
  SQLite table (`schema.sql`), wired into `main.js`'s `refreshStatus`. Fires once per
  reset, keyed to the binding window (a 5-hour reset while Weekly is still maxed does not
  fire). Kill-switch: `notifications.notifyOnReset` in `config/config.json`. This is
  separate from the existing 80%/95% threshold alerts. New `tests/notify.test.js`; test
  count 172 → 178.
- **Swift app rebuilt + reinstalled** (suspect "–%" + hint line in the dropdown, the
  eighth session's countdown chips, the ninth session's per-provider ring-gauge redesign,
  and the tenth session's remaining-based rings/5-hour Claude ring/maxed countdown/scoped
  right-click above).
- **Docs complete**: USER-MANUAL, SETUP-GUIDE, CREATION-GUIDE, TROUBLESHOOTING,
  DATA-SOURCES, STATUS-CONTRACT all current as of 2026-07-17 for a non-technical reader.

## Tenth session (2026-07-17): rings drain, Claude ring = 5-hour, maxed countdown, reset pop-ups

Commit `bc2c32b`. See the bullet points in "Current state" above for the full list;
plain-English detail lives in `docs/USER-MANUAL.md` (menu-bar section), architecture
detail in `docs/CREATION-GUIDE.md`, and the reset-notification mechanism in
`docs/DATA-SOURCES.md`. Test count 172 → 178 (`tests/notify.test.js` new).

## Ninth session (2026-07-17): Menu-bar redesign — three ring-gauge items

The menu bar no longer shows one combined text item. It now shows three separate items
— Claude, Codex, Antigravity — each with the provider's name and a small ring gauge that
fills clockwise and colors green/amber/red as that provider nears its limit (green under
70%, amber 70–90%, red 90%+; Antigravity's ring tracks the Gemini pool). Left-click a
name to open that provider's own app; right-click (or Control-click) for the detailed
dropdown (bars + reset pills, Open Dashboard/Refresh now/Quit). ⌘-drag to reorder. See
`docs/USER-MANUAL.md` for the full plain-English description and `docs/CREATION-GUIDE.md`
for the Swift architecture (`MenuBuilder.swift` + new `MenuRowViews.swift`). Commit
`8ea58e2`. Tests remain 172/172 (Swift isn't covered by `npm test`).

## Eighth session (2026-07-17): Claude self-heals in real time; Antigravity leads with Gemini

- **Claude auto-refresh — the big one.** The dashboard no longer needs Anthony to
  manually run `claude` in Terminal to keep Claude's numbers live. A new LaunchAgent,
  `com.anthony.ai-usage-claude-refresh` (installed by `scripts/install.sh`, which now
  sets up **three** LaunchAgents total), runs `scripts/refresh-claude-auth.sh` every 4
  hours (`StartInterval`, plus `RunAtLoad`). That script runs the real `claude` CLI with
  a throwaway one-word prompt (`claude -p "ok" --model haiku`) purely to make the CLI
  refresh its own Keychain OAuth token — this app still NEVER refreshes the token
  itself, it just triggers the one tool that's allowed to. New
  `collector/lib/claude-auto-refresh.js` also kickstarts that same LaunchAgent
  immediately whenever the collector's own Claude poll hits an auth failure (capped to
  once per `cooldownMin` = 60 min so a truly revoked login can't cause a kickstart
  loop). New config `providers.claude.autoRefresh.enabled` is the kill-switch. Net
  effect: the access token (8h life) gets refreshed roughly every 4 hours automatically,
  so Claude's official numbers should now stay live with zero action from Anthony — the
  in-app `hint` text was softened to match (only suggests running `claude` by hand if
  things are still stuck after several hours, not as the routine fix anymore).
- **Antigravity now leads with Gemini** (`bucketWindows()` in `antigravity.js`): the two
  quota pools used to sort alphabetically (Claude+GPT first); now explicitly ranked so
  `gemini_bucket` always sorts first. The menu bar's "A %" figure, the Antigravity tab,
  and the Overview card all now show/lead with the Gemini pool.
- **Antigravity decode fix**: the IDE's `state.vscdb` cache format nested the quota data
  two more plain-protobuf envelope levels deep; the decoder now descends into those too,
  so the closed-IDE fallback works again.
- **Antigravity staleness fix**: a cached snapshot from a closed IDE is no longer
  wrongly flagged stale (quota only changes while the IDE runs, so an old-mtime snapshot
  is still the true current value until its reset time passes). `lastSuccessAt` now
  reflects read-time; `meta.snapshotAt` carries the file's real mtime as an honest
  "as of" caption in the menu-bar tooltip.
- **Resets are now prominent**: dashboard bars show a "Resets in 2h 15m" countdown chip;
  Overview rings' reset text is no longer muted; the menu bar's cycling title shows a
  compact per-provider countdown (`C 89% ↻2h48m`); the dropdown lists each reset on its
  own line; long countdowns format as days. New additive `status.json` fields
  `resetsFriendly` / `resetsCountdown` (precomputed, so consumers don't need their own
  date math).
- **Cleanups**: removed a duplicate `escapeAttr` helper (uses `escapeHtml`), deleted the
  dead `dashboard/tabs/gemini.js`, added `docs/STATUS-CONTRACT.md` + a shape test.
  Test count 144 → 172.

## Lane Planner module map (as shipped, 2026-09-22)

`dashboard/lane-planner/app.js` was 5,086 lines, the largest file in these tools. Two
plans broke it up, both as pure code motion: every function kept its name, parameters and
body, and the page's look and behavior did not change either time.

1. The app.js split (`docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md`, complete 2026-09-22) took
   `app.js` down to an entry file plus eleven modules. One of those, `board.js`, was still
   1,400 lines and still mixed several jobs, because its four ranges called each other in
   both directions and pure motion could not separate them without a plan of its own.
2. The board.js split (`docs/PLAN-2026-09-BOARD-JS-SPLIT.md`, complete 2026-09-22) was
   that plan. It broke `board.js` into nine modules, leaving `board.js` at 90 lines
   holding only `renderBoard` and `renderAll`.

The ten parity screenshots and seven scripted journeys are byte-identical before and after
both plans, at 0 differing pixels.

`app.js` is still the page's only entry script, and it still exports every name it
exported before either split, so `index.html` and existing tests needed no import changes.

This table is the real import and export surface on main, read from the shipped files
rather than from either plan's tables. "Split modules" are the twenty listed here;
"siblings" are the six that predate both splits.

| Module | Lines | Imports from split modules | Sibling imports | Exports |
|---|---|---|---|---|
| `teams.js` | 148 | none (acyclic by rule, so `state.js` may call `makeTeam()` while it loads) | catalog, generator | TEAM_DEFAULTS, makeTeam, makeTeamFallback, migrateLayout, parsePlanTeams |
| `util.js` | 136 | none | none | PLAN_ID_HELP, announce, basenameOf, el, planIdFromPath, planIdFromPlanText, slugify, todayStamp, validatePlanId |
| `focus.js` | 228 | util | catalog | clearApiError, copyText, currentFocusKey, resolveFocusKey, restoreFocus, showApiError |
| `api.js` | 492 | none | generator | LAYOUT_NAME_HELP, MOCK_ENABLED, apiFetch, fetchJson, mockPlan, mockRun, runViewFetchJson |
| `state.js` | 153 | teams, util | catalog | coordinatorModels, defaultEffortFor, defaultIntegrationTeamId, defaultTeamId, makeSlot, modelById, nonCoordinatorModels, runtimeLabelForModelId, slotRegistry, state |
| `layout.js` | 641 | teams, state, warnings | catalog, generator | buildLayout, buildLayoutForSave, toApiLayout, toSavedLayoutPayload |
| `warnings.js` | 188 | util, state, assign, board | none | isOverridden, keepWarning, renderWarningBadges, resolveOverrideSlotId, stableSlotUidForWireSlotId, swapSlotWithFallback, translateWireOverridesToStable |
| `pool-badges.js` | 124 | state | rules | countdownNodeRefs, formatResetCountdown, poolBadgeInfo, restartCountdownTick, serverCountdownText, setCountdownNodeRefs, tickCountdownNodes |
| `assign.js` | 111 | util, state | catalog | assignToSlot, defaultFallbackFor, findSlot |
| `selection.js` | 49 | state, assign, tray, board | none | clearSelection, selectCard, selectSlot |
| `preview.js` | 69 | state, layout | generator | renderPreview |
| `tray.js` | 211 | util, focus, state, pool-badges, assign, selection, board | catalog | renderTray, wireDropTarget |
| `slot.js` | 440 | util, state, warnings, selection, tray, preview, board | dialogs | laneIdForSlot, ownedPathsDisabledFor, removeLastRemovableSlot, renderReadOnlyCompletionReviewerBlock, renderReviewerBlock, renderSlot, writeStatusFor |
| `columns.js` | 141 | util, state, warnings, slot, preview, board | none | renderColumn, renderIntegrationColumn |
| `teams-strip.js` | 338 | teams, util, focus, state, warnings, preview, board | catalog | addTeam, deleteTeam, renderTeamsStrip |
| `view.js` | 135 | teams, state, layout, assign, board, app | none | VIEW_KEY, applyChartMode, applyView, handleChartLayoutChange, initChartMode, initView |
| `board.js` | 90 | util, focus, state, layout, warnings, pool-badges, tray, columns, teams-strip, preview, app | rules | renderAll |
| `layouts-menu.js` | 775 | teams, util, focus, api, state, layout, warnings, board, app | catalog, generator, dialogs | applySavedLayout, isBoardNotEmpty, loadPlanIntoBoard, loadPreset, parsePlanLanes, stubParsePlanLanes, toggleLayoutsMenu |
| `write-dialog.js` | 638 | util, focus, api, state, layout, board, slot, layouts-menu | dialogs | initWriteDialog |
| `app.js` (entry) | 394 | util, focus, api, state, layout, board, selection, preview, teams-strip, view, layouts-menu, write-dialog | dialogs | 51 names: the 46 it exported before the app.js split, plus the five below |

Siblings (`catalog.js`, `dialogs.js`, `generator.js`, `rules.js`, `run-view.js`,
`team-chart.js`) predate both splits and were not touched by either.

Three of the nine keep declarations private. `board.js` declares `renderBoard` and
`renderAll` and exports only `renderAll`. `tray.js` keeps `TOUCH_DRAG_THRESHOLD_PX`,
`touchGhost` and `startTouchDrag` internal, and `preview.js` keeps `planPathFor` and
`runTreePathFor`. The other six export every declaration they hold.

### What each of the nine owns

- `selection.js`: which model card or slot is currently picked, and clearing it.
- `assign.js`: putting a model into a slot, picking its fallback, finding a slot by id.
  The one module below the cycle, so it imports nothing that imports back.
- `tray.js`: the model card strip, drag and drop, and the touch drag with its ghost.
- `slot.js`: one slot card, its reviewer blocks, its write status, and removing a slot.
- `columns.js`: the Critics, Writers and Researchers columns and the Integration column.
- `teams-strip.js`: the teams panel above the tray, and adding and deleting a team.
- `view.js`: Board or Chart, Planned or Live, and the chart's layout change handler.
- `preview.js`: the plan markdown and kickoff prompt preview.
- `board.js`: `renderBoard`, and `renderAll`, the hub every handler calls.

### Load order

`teams.js`, `util.js`, `focus.js`, `api.js`, `state.js`, `pool-badges.js` and `assign.js`
sit below one allowed cycle. That cycle is now thirteen modules: `{app, board, selection,
tray, slot, columns, teams-strip, view, preview, warnings, layout, layouts-menu,
write-dialog}`. Inside it no module reads another member's
binding while it loads, only inside functions. `app.js` is the entry, so its dependencies
finish loading before its own body runs, and `boot()` is its last statement. A load-effects
test pins the exact list of load-time effects against
`tests/fixtures/lane-planner-split/load-effects.json`.

`preview.js` is a cycle member rather than a leaf: `renderPreview` calls `buildLayout` and
`toApiLayout` from `layout.js`, `layout.js` imports `warnings.js`, and `warnings.js`
imports `board.js`, whose `renderAll` calls `renderPreview` back.

### The five permanent app.js exports beyond the baseline 46

An ES module cannot read a binding another module has not exported, so the modules that
moved out needed these five names from the entry file. They are permanent, not a leftover
of a part-finished split, and `tests/lane-planner-page.test.js` keeps them in their own
`APP_JS_SPLIT_STRUCTURE_EXPORTS` list so the export assertion stays an exact match.

- `chartInstance`: the mounted team chart. Stays in app.js with the chart mounting; `board.js` reads it.
- `chartMode`: the current planned or live chart mode, a module-level `let` that stays with `chartInstance`; `view.js` reads it.
- `setChartMode`: the setter `view.js` calls instead of assigning `chartMode`, because a module cannot assign to an imported binding. One of the app.js split's two allowed setter substitutions.
- `runViewInstance`: the mounted run view. Stays in app.js with the run-view mounting; `layouts-menu.js` calls `runViewInstance.setPath(...)` after loading a layout.
- `syncPlanIdValidity`: validates the plan id field, which stays in app.js with the plan identity fields; `layouts-menu.js` calls it from `applySavedLayout` and `loadPlanIntoBoard`.

### Working on these files

`scripts/check-lane-planner-split.mjs c92a186 --manifest scripts/check-lane-planner-split.manifest.json`
proves every one of the 157 baseline top-level statements still exists exactly once, in its
assigned module, unchanged apart from the entries in
`scripts/check-lane-planner-split.allow.json`. Run it and `npm test` after any change to
these modules, and the journeys comparison
(`node docs/runs/2026-09-22-lane-planner-split/baseline/journeys.mjs --compare docs/runs/2026-09-22-lane-planner-split/baseline/fixed --serve .`)
for anything that could touch the page. Never re-record `baseline/fixed/` or
`tests/fixtures/lane-planner-split/load-effects.json`: if they disagree with the page, the
change is wrong, not the baseline.

## Running on this Mac

- Collector: LaunchAgent `com.anthony.ai-usage-collector` (KeepAlive). Restart:
  `launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector`. Never run a second
  copy by hand while it's loaded.
- Menu bar: `/Applications/AI Usage.app` (login item, LaunchAgent
  `com.anthony.ai-usage-app`). Rebuild: `scripts/build-menubar.sh`, then copy to
  /Applications and relaunch.
- Claude statusline hook: configured in `~/.claude/settings.json` (Anthony approved) —
  writes `data/claude-ratelimits.json` during Claude Code sessions.
- Claude auto-refresh: LaunchAgent `com.anthony.ai-usage-claude-refresh` (StartInterval
  4h + RunAtLoad), runs `scripts/refresh-claude-auth.sh`. Restart/test the same way:
  `launchctl kickstart -k gui/$UID/com.anthony.ai-usage-claude-refresh`. Its own log is
  `data/claude-refresh.log`. This one is new this session — re-run `scripts/install.sh`
  if it isn't showing up yet in `~/Library/LaunchAgents/`.

## Remaining work (in order)

1. **Phase 5 tail**: re-verify install.sh/uninstall.sh line-by-line (machine-written,
   lightly reviewed; SETUP-GUIDE documents what they do — now with a third LaunchAgent to
   check too). *(Notification scope changed July 30, 2026: Anthony wants ONLY "limit has
   reset" pings, for Claude's 5-hour + weekly and Codex's weekly, on every rollover.
   `notifyOnThreshold: false`, `resetPingMode: "every"`,
   `resetPingProviders: ["claude","codex"]`. New per-window state table
   `reset_arm_window` — see PROGRESS.md for why the old `reset_arm` couldn't do this and
   why reset instants must be compared with a tolerance. Delivery moved off `osascript`
   (which macOS attributes to Script Editor) onto the menu-bar app via
   `notify-queue.json` + `NotificationBridge.swift`; this REQUIRES the bundle be
   registered with `lsregister`, now a step in `install.sh`. Verified end to end against
   the running collector. `POST /api/test-notification` is still unwired
   (`http-server.js:556` as of 2026-11-03, no `hooks.onTestNotification`) — use
   `scripts/send-test-notification.js` instead, or wire the hook to call it.)*
2. **Confirm the Claude auto-refresh LaunchAgent actually fires and works** on a real
   schedule over the next several hours/days: check `data/claude-refresh.log` shows
   periodic "still fresh" / "refresh completed" lines, and confirm Claude's official
   numbers (`oauth_api` source, not the statusline fallback) stay live without Anthony
   ever running `claude` by hand.
3. **Antigravity credits decrement check** (see above) — then remove the UI caution.
4. Optional/stretch: enable + verify the Gemini provider (deprioritized — Antigravity
   covers the Google side); design-review tweaks via claude.ai/design (project id
   2ea8dcef-8541-474f-9730-efb07ceb4aae).

## Rules that keep biting (do not relearn)

- ONE AI per project folder. If files change unexpectedly: `pgrep -fl code_mode_host`
  AND check the commit's Co-Authored-By — our own subagents have committed mid-session
  before (tell subagents "do NOT commit").
- Never refresh Claude's Keychain OAuth token; never log Antigravity's csrf token; read
  ONLY the userStatus key from state.vscdb (it holds refresh tokens under other keys).
- `utilization` comes only from a provider's own source — never computed from local
  token sums. Local sums are always labeled "measured locally".
- rollups.js uses raw NUL map-key separators — grep needs `-a`.
- macOS Python lacks SSL certs (use node); `node --input-type=module -e` for top-level
  await; Browser pane can half-black screenshots mid-scroll and ignores hash-only
  navigate() (set location.hash via javascript_tool).
- Subagent delegation: Opus = engines/Swift, Sonnet = providers/UI/docs, Haiku =
  tests/notify; the director (Fable) reviews everything, runs all verification, and does
  all config/settings/commit actions.
