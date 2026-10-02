# Lane 0 critique: coordinator rulings (2026-10-02)

The critic was Claude Opus 5.5 · high, read-only. It returned 17 findings: 5 high, 7 medium, 5 low. Each ruling below was sent to the lanes still building. Lane 6 copies the final outcome of each one into the plan's Decisions log.

| ID | Sev | Finding (short) | Ruling | Owner |
|---|---|---|---|---|
| C1 | High | Dollar numerator (ledger total_tokens x weight) is in different units from the database denominator; Claude helper share can exceed 100% | Accepted. Numerator is recomputed from ledger input/cached/output with the database formula. Test that a month's share is never above 100% | L1 |
| C2 | High | Thread-id matching works for Codex only; Claude subagent usage sits under parent sessions | Accepted. Claude: subtract only ledger-matched subagent events from chats and never drop parent sessions; non-ledger subagents stay in chats. No-double-count test | L1 |
| C3 | High | Weekly % copies the Advisor's mixed-provider budget | Accepted. Budget is per provider from its own window, anchored to resets_at, and shows null below 10% utilization. Same fix in the Advisor | L1, L4 |
| C4 | High | Lane 3 deleting retired catalog ids breaks pool-preflight.mjs | Accepted. Retired ids stay in the catalog with retired: true and are hidden from the tray; Opus 5.5 entry added. Lane 5 keeps pool-preflight --check passing; Lane 6 reruns it after merging | L3, L5, L6 |
| C5 | High | Hiding work projects only on Results does not make the phone page private; plan missed CONFIDENTIAL_SUBSTRINGS and grouping | Rejected by Anthony, 2026-10-02: "dont hide anything". No project is hidden on any tab, Results included; grouping kept. Section, dispatch id and notes text are still not in the response shape, and test fixtures stay synthetic because the repo goes to GitHub | L1 |
| C6 | Med | Gemini "upper bound" is an undercount | Accepted. Divide by tokensRecordedJobs | L1 |
| C7 | Med | Role/outcome mapping differs from weekly_report.py; acceptance 2 cannot pass as written | Accepted. Legacy roles ported (luna, sol, terra, reviewer, hygiene), ok counts as pass, a blank attempt counts as 1. Acceptance 2 restated as normalized per-role counts | L1 |
| C8 | Med | Resumed runs make first-try/rework unclear | Accepted. Last row per family per attempt decides; a resume is not rework | L1 |
| C9 | Med | Blank effort and Gemini effort-in-id split data | Accepted. Gemini effort taken from the model id; per-model "all" total row added | L1, L2 |
| C10 | Med | Stored smaller-Claude advice remains in the database | Accepted. Versioned one-time reclassification (INSERT OR REPLACE, no deletes) plus a read-path guard; Codex ladder renamed | L4 |
| C11 | Med | agy JSON traps (shared stdout/stderr, empty JSON reply, real ledger in smoke run, undefined row fields) | Accepted. All four fixed; smoke run uses a scratch ledger | L5 |
| C12 | Med | No rollback for shared live scripts | Accepted. Lane 6 records the pre-merge commit and a revert command per repo, and merges Lane 5 last after --check | L6 |
| C13 | Low | Test filename glob overlap | Accepted. Lane 1 uses tests/results-api*.test.js | L1 |
| C14 | Low | Old model names in history.js | Accepted. Lane 4 owns that one rename | L4 |
| C15 | Low | Project filter meaning for chats | Accepted. Filter applies to helper jobs only; chats show an "all projects" note | L1, L2 |
| C16 | Low | Month boundaries and price history | Accepted. Local month, today's prices, stated on the tab | L1, L2 |
| C17 | Low | Stale plan wording ("Luna", "Codex builds", unnamed browser check) | Accepted. Lane 6 fixes the plan text | L6 |
