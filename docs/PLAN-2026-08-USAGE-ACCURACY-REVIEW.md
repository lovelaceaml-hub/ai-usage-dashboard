# Usage accuracy and whole-app review plan

Date: 2026-08-21

## Setup

- **Lead/controller:** Codex · gpt-5.6-sol (current session effort; the desktop runtime did not expose an exact rung)
- **Implementation lane:** Codex only · bounded edits delegated to the tuned `executor_luna` role (gpt-5.6-luna · max); controller owns integration and documentation
- **Fallback:** gpt-5.6-terra · high, only if the tuned executor role is unavailable
- **Agents:** yes · two non-overlapping bounded provider-parser capsules, followed by a fresh read-only reviewer
- **Review:** reviewer_terra (gpt-5.6-terra · high) · requirements, accuracy, regression, security, accessibility, documentation, and false-completion evidence

## Requested outcome

1. Remove the unexplained Claude "Nimbus Quill" row.
2. Record Claude's real Weekly Fable limit correctly.
3. Review the entire collector, database, dashboard, phone layout, menu-bar data contract, provider honesty, accessibility, runtime health, documentation, and backup state.
4. Correct material problems found by the review, verify the real installed app, and preserve Anthony's local history and unrelated work.

## Sections

### 1. Reproduce and trace

- Compare `data/status.json` with a read-only, credential-safe summary of each provider's current response.
- Inspect service logs, database integrity, source history, and existing tests.
- Record exact causes before editing.

### 2. Correct provider accuracy

- Parse Claude's current structured `limits` response, including model-scoped weekly limits.
- Stop exposing undocumented internal Claude placeholders and stop fabricating a 0% Fable limit.
- Remove Antigravity weekly bars that its source does not provide.
- Label Codex Spark from its reported window length rather than assuming weekly.

### 3. Whole-app quality review

- Check all API routes, calculations, stale/expired behavior, database invariants, navigation, keyboard access, desktop/phone composition, error/empty states, and documentation claims.
- Make only small, evidence-backed corrections within the established design.

### 4. Verify and hand off

- Run focused tests, the full suite, syntax checks, database integrity, and a real browser walkthrough.
- Use a fresh independent reviewer and resolve important findings.
- Restart the live collector, confirm current values, update project records, commit, and push to the existing private backup.

## Build log

- **2026-08-21 — Section 1 complete.** Reproduced Claude status as Weekly 68%, synthetic Weekly Fable 0%, and internal `nimbus_quill` 0%. A credential-safe live response inspection showed the official `limits` list reports `weekly_scoped` Fable at 100% with the same weekly reset. Database `PRAGMA quick_check` returned `ok`; no negative token rows were found. Review also found fabricated Antigravity weekly windows, a Spark 300-minute window mislabeled weekly, and keyboard-inaccessible roving tabs. Implementation lane and review setup matched the plan; no lane switch.
- **2026-08-21 — Section 2 complete.** The Claude parser now reads the structured `limits[]` list, accepts valid inactive account-wide entries, maps known friendly scoped models, suppresses undocumented buckets, and no longer fabricates Fable. Antigravity emits only source-backed 5-hour pools; Codex Spark labels follow `windowMinutes`. Provider-focused regressions passed.
- **2026-08-21 — Section 3 complete.** The wider review fixed ARIA tab keyboard navigation and prevented formerly fabricated Antigravity/Fable snapshots from appearing in History or exports while retaining the raw database for audit. It also hardened Antigravity grouping so coincident reset/percentage signatures cannot merge separate provider families or create duplicate keys.
- **2026-08-21 — Section 4 complete.** Full Node suite passed 278/278; JavaScript syntax, diff, and SQLite integrity checks passed. The restarted live collector reported Claude 5-hour 60%, Weekly 68%, Weekly Fable 100%; Codex Weekly 4% and 5-hour Spark 0%; Antigravity exactly two expired 5-hour family pools. Desktop (1440 × 900) and phone (390 × 844) walkthroughs showed no overflow or browser errors; keyboard tabs worked; axe reported zero violations after one contrast correction; local vitals were TTFB 11.3 ms, FCP 148 ms, LCP 180 ms, CLS 0; and a clean Swift release build passed. Terra's independent review found history-provenance and Antigravity-grouping edge cases; all were fixed, regression-tested, and re-reviewed with no actionable finding remaining. The existing GitHub backup was confirmed private on `main`; this reviewed commit is the backup payload. No lane switch.
- **2026-09-03 — Antigravity live source repaired (follow-up, Claude lane at Anthony's request).** Anthony reported the dashboard disagreeing with Antigravity's own limits panel. Two causes, both confirmed against the running IDE. (1) Antigravity 2.12 renamed its language server to `/Applications/Antigravity.app/Contents/Resources/bin/language_server`; discovery matched only the old `language_server_macos`, so every poll failed over to the cached `state.vscdb` snapshot and published readings that were hours old. (2) Section 2 had removed the Antigravity weekly bars as unsourced, which was correct for `GetUserStatus`: that payload carries the 5-hour buckets alone. The weekly limits are real and do have a local source, `RetrieveUserQuotaSummary` on the same port, which is the RPC behind the IDE's own limits panel. The provider now matches the binary at a path boundary, keeps the `--app_data_dir` guard, tries every candidate process, and builds its windows from the quota summary with the per-model 5-hour buckets as fallback. `gemini_weekly_bucket` and `claude_gpt_weekly_bucket` are therefore source-backed contract keys now, not fabrications; `docs/STATUS-CONTRACT.md` and `docs/DATA-SOURCES.md` were corrected. Live restart verified all four windows against Anthony's own screen (Gemini 5-hour 100% used, Gemini weekly 17%, Claude/GPT 5-hour 0%, Claude/GPT weekly 45%) with matching resets; desktop and 375-wide phone walkthroughs showed all four bars with their model chips and no console errors; `PRAGMA quick_check` returned `ok`. Full suite 287/288, the single failure being a pre-existing `claude-auth-recovery` expectation left by an uncommitted local edit to `scripts/refresh-claude-auth.sh`, untouched here. No lane switch inside the original plan sections.
- **2026-09-03 — Antigravity "This week by model" added (follow-up, Claude lane, Anthony chose the approach).** Antigravity publishes no token counts, and `GetAllCascadeTrajectories` retains only the last couple of conversations with no model attached, so the token-based breakdown Claude and Codex have cannot be reproduced. Presented with the options, Anthony chose sampled attribution. Each poll now compares every weekly pool's exact `remainingFraction` against the previous reading and credits the drop to the model resolved from `defaultOverrideModelConfig`. Honesty guards: credit only when the selected model draws on the pool that actually moved, ignore movement under 0.05 percentage points as provider rounding, re-baseline on a changed weekly reset instead of counting the refill, and keep unplaceable movement as a visible "Not attributed" row. New tables `antigravity_quota_attribution` and `antigravity_quota_cursor` in `schema.sql`; `weeklyModels` entries carry `weeklyPercent` rather than `tokens` for this provider only. `MenuRowViews`/`StatusModel` render either unit, and the Antigravity dashboard tab gained the matching card with copy stating it is an attribution and that the quota bars remain authoritative. Verified: 298 of 299 tests pass (the one failure is the same pre-existing `claude-auth-recovery` expectation); eleven new focused tests cover baseline, wrong-pool refusal, refill, rounding, week rollover, and the published rows; a clean Swift release build plus `scripts/install.sh` reinstall; the live dashboard shows the honest empty state now and, checked against an injected display-only payload in one browser tab, renders populated rows sorted descending with the "Not attributed" row; `PRAGMA quick_check` returned `ok`.
