# AI Usage Dashboard: Results Tab

Add a **Results** tab to the AI Usage Dashboard that shows how well each model and effort level actually does its jobs: how many jobs, how often they pass on the first try, how long they take, and what they cost in dollars and in share of the weekly limit. Feed the same numbers into the Lane Planner as track-record badges on its model cards, bring the Lane Planner and the Advisor in line with the 2026-10-01 "Opus 5.5 only" ruling, and fix helper logging so future numbers are complete.

Links once shipped: http://127.0.0.1:8990 (Results tab) and http://127.0.0.1:8990/lane-planner on the Mac; https://anthonys-macbook-pro.tailb0b3c2.ts.net:8990 on the phone.

## Context

Why this exists: Anthony's original goal for the retired AI Project Operating System was to see the efficiency of his models and tasks (time, cost, success) in a visible format, and to plan agent teams in detail. The dashboard already shows usage, speed, history and an Advisor, and the Lane Planner already composes teams. What is missing is **results**: whether work succeeded, per model and effort, with a cost. Review and decisions: this plan's Decisions log below, and `/Users/anthony/Projects/Archive/AI_Project_Operating_System/docs/RETIRED-2026-10-01.md`.

What exists and is reused, not rebuilt:

- Dashboard repo `/Users/anthony/Projects/ai-usage-dashboard`: Node 24, zero dependencies, collector `collector/main.js`, routes in `collector/lib/http-server.js`, SQLite via `collector/lib/db.js` and `collector/lib/schema.sql`, tabs in `dashboard/tabs/*.js` registered in the `TABS` array of `dashboard/app.js`, Advisor in `collector/advisor/*` and `dashboard/tabs/advisor.js`, Lane Planner in `dashboard/lane-planner/*` and `collector/lib/lane-planner-api.js`, config in `config/config.json` (`modelWeights`, `modelLadders`). Tests: `node --test 'tests/**/*.test.js'`, baseline 811 passing, 0 failing (2026-10-01).
- Usage log `/Users/anthony/Projects/docs/orchestrator-ledger.csv`: one row per helper dispatch (934 rows since 2026-09-01, 30 projects). Columns include `timestamp_utc, dispatch_id, attempt, project, section, role, model, effort, thread_id, duration_s, total_tokens, outcome`. Written by `/Users/anthony/.claude/skills/codex-dispatch/scripts/ledger-append.sh` and `ledger-from-transcript.py`.
- Weekly report `/Users/anthony/Projects/scripts/weekly_report.py`: its `read_ledger` keeps the last row per `dispatch_id` and `attempt`, `family_id` strips retry suffixes, and its confidential-project rule (manifest `/Users/anthony/Projects/docs/docs-mirror-manifest.json` `neverProjects` plus its built-in fallback list) hides work projects. Results must use the same three rules.
- Retired AI OS pieces to port (read-only sources, copy the logic, never import across repos):
  - Ledger parser and mappings: `parseLedgerCsv`, `mapRoleToTaskClass`, `mapOutcome` in `runtime/imports/ledger-csv.mjs` inside `/Users/anthony/Projects/_archive/worktree-snapshots-2026-09-30/AI_Project_Operating_System/L6/untracked.tar.gz` (extract to a scratch folder with `tar xzf`; its 28 tests and synthetic fixture are a starting point).
  - Measure definitions: `/Users/anthony/Projects/Archive/AI_Project_Operating_System/runtime/analytics/catalog.mjs` (first-pass acceptance, rework rate, cost and worker-seconds per accepted unit).
  - agy JSON usage parsing: `/Users/anthony/Projects/Archive/AI_Project_Operating_System/runtime/providers/antigravity/parser.mjs`.

## Settled interfaces

**GET `/api/results?days=7|30|90&project=<name>|all`** (default `days=30`, `project=all`), owned by Lane 1, consumed by Lanes 2 and 3:

```json
{
  "generatedAt": "ISO",
  "window": { "days": 30, "from": "ISO", "to": "ISO" },
  "prices": { "currency": "USD", "claude": 200, "codex": 100, "antigravity": 19.99, "source": "default|edited" },
  "helperJobs": {
    "groups": [
      { "jobType": "build|review|explore|docs|other",
        "rows": [
          { "model": "gpt-6-luna", "effort": "high|null", "jobs": 12, "families": 10,
            "firstTryPct": 80, "reworkPct": 20, "problemsFoundPct": null,
            "medianMinutes": 6.1, "weightedTokens": 1234567, "tokensRecordedJobs": 11,
            "usdPerFinishedJob": 0.41, "usdIsUpperBound": false,
            "weeklyPctPerJob": 0.3, "enoughData": true } ] } ],
    "notRecorded": { "tokens": 0, "effort": 0, "duration": 0 },
    "skippedRows": 0
  },
  "chats": {
    "rows": [ { "provider": "claude|codex", "model": "claude-opus-5-5", "sessions": 120,
                "medianMinutes": 9.0, "weightedTokens": 0, "usd": 0, "weeklyPct": 0 } ],
    "note": "Antigravity reports no per-chat usage."
  },
  "projects": ["visible project names", "Work project (hidden)"]
}
```

**PUT `/api/results/prices`** with `{ "claude": n, "codex": n, "antigravity": n }` (monthly USD, each 0 to 10000). Writes `data/subscription-prices.json` atomically; guarded exactly like the existing Lane Planner write routes in `collector/lib/lane-planner-api.js`. Defaults live in `collector/results/defaults.js`: Claude 200, Codex 100, Antigravity 19.99.

**Definitions (all lanes use these words and rules):**

- Dedupe: keep the last ledger row per `dispatch_id` and `attempt`.
- Skip and count in `skippedRows`: malformed rows; `model` empty, `none` or `stub`; `role` `none` or `stub`; `outcome` `setup` or `running`.
- Job type from role: `executor` build; `independent-reviewer`, `critic`, `document-fact-reviewer` review; `explorer` explore; `doc-writer` docs; anything else other.
- Outcome: `pass`, `success`, `landed` pass; `fail`, `expected-timeout`, `partial` fail; `blocked` blocked.
- Family: `family_id` from `weekly_report.py`. First-try %: families whose attempt 1 passed, over families (build, explore, docs, other). Rework %: families with more than one attempt. Review rows show `problemsFoundPct` (verdict fail) instead of a success rate, because a reviewer that rejects work did its job.
- Weighted tokens: `total_tokens` times the model's `modelWeights` entry; a model with no weight uses 1.0 and is flagged.
- Dollars: a row's weighted tokens over the provider's total weighted usage in the same calendar month (dashboard database for Claude and Codex, which already includes helper runs) times that month's price, summed per group and divided by passed jobs. Antigravity has no per-chat usage, so its denominator is logged Gemini jobs only and `usdIsUpperBound` is true.
- Weekly %: weighted tokens over the same estimated weekly budget the Advisor uses (`collector/advisor/weekly-report.js`, weighted use divided by current weekly utilization), always labeled "about".
- `enoughData` is true at 5 jobs or more; below that the UI shows "not enough data yet (n)". Never borrow numbers from an older version of a model.
- Privacy: work projects appear as "Work project (hidden)", their sections never appear, and they are excluded from the project filter list.
- No double counting: a dashboard chat session whose id matches a ledger `thread_id` (Codex `codex exec` runs, Claude agent ids) is excluded from `chats`.

## Lanes

Runner: coordinator

Run tree: /Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-10-results-tab/ (the coordinator creates it at launch with `/Users/anthony/.claude/scripts/new-run-tree.sh`).

Every build lane writes in its own worktree under `/Users/anthony/.claude/worktrees/2026-10-results-tab/<lane>`. Lanes 1 to 5 start together; Lanes 2 and 3 build against a fixture of the settled `/api/results` shape and switch to the live route at integration. Lane 6 runs last.

Recommended start: after the Codex primary refill (Saturday 2026-10-03, 11:18 PM local; read `resetsAt` live), because Codex was at 86 percent of its week on 2026-10-01. Claude weekly refills Tuesday 2026-10-06, 11 PM.

### Lane 0: Plan critique (attacker)
Setup: frontier · high · Lane: Codex (read-only) · Review: none
  Claude: Opus 5.5 · high (only if the Codex runner cannot run)
  Codex: gpt-6-astra · high via the codex-dispatch read-only runner
  Antigravity: none
Worktree: none (read-only)
Depends on: none
Agents: none
Reviewers: none (this lane is the reviewer)
Hygiene: none

Brief: argue against this plan file. All material objections, severity-ranked, with evidence for each; approval is not an allowed output. Focus: the cost and weekly-limit formulas, double counting between sections, privacy of work projects on a phone-reachable page, the agy JSON switch in Lane 5, Lane Planner saved plans that name retired models, and anything too ambiguous for a fresh executor. Findings go to Lane 6, which records each as accepted (plan or code changes) or rejected (with a reason) in the Decisions log. A finding that needs a new choice from Anthony goes to him.

### Lane 1: Results data and API
Setup: frontier · high (fallback: balanced · high) · Lane: Codex · Review: controller
  Claude: Opus 5.5 · high (fallback: Opus 5.5 · medium)
  Codex: gpt-6-luna · high via codex-dispatch (fallback at 80 to 94 percent: Gemini 3.8 Flash (High))
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-10-results-tab/L1
Depends on: none
Agents: none
Reviewers: controller=Claude Opus 5.5 · high; independent=none
Hygiene: Gemini 3.8 Flash (Low) sweep before review

Owns: `collector/results/**` (new), the two route registrations in `collector/lib/http-server.js`, `data/subscription-prices.json` handling, `tests/results*.test.js` and `tests/fixtures/results/**`. Does not touch `config/config.json`, tabs, the Lane Planner or the Advisor.

Work: port the ledger parser and mappings, implement every definition above, read the ledger path from a constant in `collector/results/defaults.js` (`/Users/anthony/Projects/docs/orchestrator-ledger.csv`), read chats from the existing database, serve both routes. Recompute on request with a 60-second in-memory cache keyed by query.

Acceptance:
1. A synthetic fixture ledger covering duplicates, a retry family, a malformed row, review rows, a work project, a Gemini row without tokens and a `setup` row produces exactly the expected JSON (one test per definition).
2. Against the real ledger, `GET /api/results?days=30` returns in under 1 second after cache warm-up, and the September 21 to 27 helper totals match `python3 /Users/anthony/Projects/scripts/weekly_report.py --end 2026-09-27 --print` row counts.
3. No work-project name or section text appears anywhere in the response (test with the manifest's list).
4. PUT with an out-of-range or non-numeric price is refused; a valid PUT survives a collector restart.
5. `node --test 'tests/**/*.test.js'` passes: 811 baseline plus the new tests, 0 failing.

Completion output: changed files, test counts, a sample real response with work projects hidden, open questions.

### Lane 2: Results tab
Setup: frontier · high (fallback: balanced · high) · Lane: Codex · Review: controller
  Claude: Opus 5.5 · high (fallback: Opus 5.5 · medium)
  Codex: gpt-6-luna · high via codex-dispatch (fallback at 80 to 94 percent: Gemini 3.8 Flash (High))
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-10-results-tab/L2
Depends on: Lane 1 interface only (build against a fixture JSON of the settled shape)
Agents: none
Reviewers: controller=Claude Opus 5.5 · high; independent=none
Hygiene: Gemini 3.8 Flash (Low) sweep before review

Owns: `dashboard/tabs/results.js` (new), the one `TABS` entry and import in `dashboard/app.js`, Results styles appended to `dashboard/style.css`, `tests/results-tab*.test.js`.

Work: a tab after Advisor named "Results". Top: 7/30/90-day switch and project filter. Section 1 "Helper jobs": one block per job type (Building, Reviewing, Exploring, Writing docs, Other), one row per model and effort with jobs, first try % (or "problems found %" for reviewing), typical time, dollars per finished job, about % of weekly limit. Section 2 "Everyday chats": per model, sessions, typical time, dollars, about % of weekly limit, with the Antigravity note. A small "Your plan prices" box with the three editable monthly prices and a Save button (PUT). Honesty marks reuse the existing "about" and "not recorded" styling; under 5 jobs shows "not enough data yet (n)"; an upper-bound dollar figure shows "at most". Follows the existing tabs' look; readable at phone width (375 px) with no sideways page scroll.

Acceptance:
1. Renders the fixture in light and dark, desktop and 375 px, with no console errors.
2. Changing the day switch or project filter refetches and re-renders; Save updates prices and the dollar column.
3. `node --test 'tests/**/*.test.js'` passes with 0 failing, including the existing design-static tests.

### Lane 3: Lane Planner models and track-record badges
Setup: frontier · high (fallback: balanced · high) · Lane: Codex · Review: controller
  Claude: Opus 5.5 · high (fallback: Opus 5.5 · medium)
  Codex: gpt-6-luna · high via codex-dispatch (fallback at 80 to 94 percent: Gemini 3.8 Flash (High))
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-10-results-tab/L3
Depends on: Lane 1 interface only (fixture)
Agents: none
Reviewers: controller=Claude Opus 5.5 · high; independent=none
Hygiene: Gemini 3.8 Flash (Low) sweep before review

Owns: `dashboard/lane-planner/**`, `collector/lib/lane-planner-api.js`, `tests/lane-planner*.test.js`.

Work:
1. Model cards match `/Users/anthony/.claude/skills/steps/references/routing.md` exactly: Opus 5.5 (Claude), `gpt-6-luna`, `gpt-6-sol`, `gpt-6-astra` (Codex), Gemini 3.8 Flash (Antigravity). Remove Fable 5.1, Opus 5, Sonnet 5, Haiku 4.5, the GPT-5.6 models, GPT-5.3 Codex Spark and Gemini 3.1 Pro from the tray and defaults.
2. A saved or imported plan that names a removed model still loads: its slot shows the old name marked "retired" and a warning, never a crash or silent swap.
3. Each card shows a badge for the role slot it sits in (writer to build, reviewer and critic to review, researcher to explore), from `/api/results?days=30`: first try % (or problems found %), typical time, dollars per finished job; "not enough data yet (n)" under 5 jobs; nothing when the API is unavailable.

Acceptance: existing Lane Planner tests updated for the new catalog and still passing; new tests for retired-model loading and the badge states (data, not enough data, API down); full suite 0 failing.

### Lane 4: Advisor under the Opus-only ruling
Setup: frontier · high (fallback: balanced · high) · Lane: Codex · Review: controller
  Claude: Opus 5.5 · high (fallback: Opus 5.5 · medium)
  Codex: gpt-6-luna · high via codex-dispatch (fallback at 80 to 94 percent: Gemini 3.8 Flash (High))
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-10-results-tab/L4
Depends on: none
Agents: none
Reviewers: controller=Claude Opus 5.5 · high; independent=none
Hygiene: Gemini 3.8 Flash (Low) sweep before review

Owns: `collector/advisor/**`, `config/config.json` (`modelLadders`, `modelWeights`), `collector/lib/model-catalog.js` if a model name must be added, `dashboard/tabs/advisor.js`, `tests/advisor*.test.js`.

Work: the Advisor never recommends a different Claude model. For a Claude session it may recommend (a) a lower effort on Opus 5.5 when the session classifies as light at high or above, or (b) the routing table's tool for that kind of job when it classifies as mechanical (Gemini 3.8 Flash for mechanical and exploration, `gpt-6-luna` for implementation), naming the routing table as the source. Codex advice uses the GPT-6 models from the routing table. Replace the outdated model names in the savings calculator weights (`claude-3-7-sonnet` and similar) with current ones. Headline wording changes from "could have used a lighter model" to "could have used lower effort or a better-suited tool".

Acceptance: tests prove no Claude recommendation names Sonnet, Haiku, Fable or any non-Opus Claude model; effort and right-tool cases covered; `GET /api/advisor` on the real data returns no smaller-Claude advice; full suite 0 failing.

### Lane 5: Complete logging going forward
Setup: frontier · high (fallback: balanced · high) · Lane: Codex · Review: controller
  Claude: Opus 5.5 · high (fallback: Opus 5.5 · medium)
  Codex: gpt-6-luna · high via codex-dispatch (fallback at 80 to 94 percent: Gemini 3.8 Flash (High))
  Antigravity: gemini-3.8-flash-high · high
Worktree: /Users/anthony/.claude/worktrees/2026-10-results-tab/L5-config (repo `/Users/anthony/.claude`) and /Users/anthony/.claude/worktrees/2026-10-results-tab/L5-skills (repo `/Users/anthony/.claude/skills`)
Depends on: none
Agents: none
Reviewers: controller=Claude Opus 5.5 · high; independent=none
Hygiene: Gemini 3.8 Flash (Low) sweep before review

Owns: `/Users/anthony/.claude/scripts/lane-launch.mjs` and its fixtures; `/Users/anthony/.claude/skills/codex-dispatch/scripts/ledger-append.sh`, `ledger-from-transcript.py` and their tests. Never stages `/Users/anthony/.claude/settings.json` (it carries another session's uncommitted changes).

Work:
1. agy lanes: switch `--output-format text` to `json` in `buildAgyCommand` and its flag allowlist, parse the final message, `denied_actions` and token usage (port from the AI OS antigravity parser), keep `failedOutputReason` working (an empty reply, `denied_actions`, `no output produced` or `RESOURCE_EXHAUSTED` still records `blocked`), and have `--collect` append one ledger row through `ledger-append.sh` with model, effort, duration and tokens.
2. Claude agent rows from `ledger-from-transcript.py` record effort when the transcript carries it, and `not-recorded` instead of blank when it does not.
3. Prove the JSON switch with one small, harmless real agy smoke run (a read-only listing in a scratch worktree) before relying on it; if agy's JSON output lacks usage, stop and ask Anthony one question rather than guess.

Acceptance: `node /Users/anthony/.claude/scripts/lane-launch.mjs --check` passes with new cases for JSON output; `bash /Users/anthony/.claude/skills/codex-dispatch/scripts/test-ledger-from-transcript.sh` passes; `bash /Users/anthony/.claude/scripts/test-audit.sh` passes; the smoke run's ledger row shows tokens and effort.

### Lane 6: Integration, docs, release
Setup: frontier · high (fallback: balanced · high) · Lane: Claude · Review: controller + independent
  Claude: Opus 5.5 · high (fallback: Opus 5.5 · medium)
  Codex: gpt-6-sol · high (fallback: gpt-6-luna · high)
  Antigravity: gemini-3.8-flash-high · high
Worktree: shared, single writer (the dashboard main checkout after merges)
Depends on: Lanes 0 to 5
Agents: none
Reviewers: controller=Claude Opus 5.5 · high; independent=Claude Opus 5.5 · high, fresh and read-only (numbers and privacy)
Hygiene: Gemini 3.8 Flash (Low) sweep before review

Work:
1. Merge Lane 1, then Lanes 2, 3 and 4; switch Lanes 2 and 3 from the fixture to the live route; merge Lane 5 in its own repos.
2. Resolve every Lane 0 finding on the record in the Decisions log.
3. Docs: `docs/USER-MANUAL.md` gets a "Results" section in plain language (what each column means, the honesty marks, why reviewing shows problems found); `docs/DATA-SOURCES.md` adds the ledger; `README.md` quick links and plan status; Lane Planner and Advisor sections updated.
4. `/Users/anthony/Projects/scripts/weekly_report.py` gains one line linking to the Results tab (stage that file by path only; the Projects index has other sessions' uncommitted files).
5. Release: straight replace (personal tool, Anthony is the only user, per `live-app-release`); restart the collector the way `docs/TROUBLESHOOTING.md` and `docs/SETUP-GUIDE.md` describe; confirm the live tab on the Mac and at phone width.
6. Completion review, then commit and push every repo touched.

Acceptance:
1. Full suite 0 failing; `node /Users/anthony/.claude/scripts/lane-launch.mjs --check` and `bash /Users/anthony/.claude/scripts/test-audit.sh` pass.
2. Live: the Results tab renders real data; two rows are hand-checked against the ledger (jobs, first try %, typical time); no work-project name appears on the page or in `/api/results`; Lane Planner shows only current models and badges; Advisor shows no smaller-Claude advice.
3. Anthony gets a plain-language summary with the links and a "What you need to do" list.

## Build log

Provisional completion-review baselines, to be confirmed by the first implementation chat immediately before its first edit:

- `/Users/anthony/Projects/ai-usage-dashboard`: a477b85. Untracked `.agents/` belongs to another session; out of scope, never staged.
- `/Users/anthony/.claude`: 1adcf45. `settings.json` has another session's uncommitted changes; out of scope, never staged.
- `/Users/anthony/.claude/skills`: 151eb2f, clean.
- `/Users/anthony/Projects` (index repo): a345cc0. 18 paths dirty from other sessions; only `scripts/weekly_report.py` is in scope, staged by path.

- 2026-10-01, Claude Opus 5.5, planning chat: plan written after the interview; gate phrase "I'm ready to plan". Not started.
- 2026-10-02, Claude Opus 5.5 coordinator: Parallel run launched. Confirmed baselines immediately before the first edit: dashboard 3b88c7b (only plan commits since a477b85), `/Users/anthony/.claude` 1adcf45, `/Users/anthony/.claude/skills` e08639e (another session committed after 151eb2f; clean), Projects index b6a73ea. Untracked `.agents/` and `.claude/settings.json` remain out of scope. Worktrees under `/Users/anthony/.claude/worktrees/2026-10-results-tab/`, branches `lane/2026-10-results-tab/<lane>`. Pool preflight: Codex primary 88% (resets 2026-10-04 06:18 UTC), Claude seven_day 3%, Gemini 0%.
- 2026-10-02, lane change by Anthony's explicit override: every lane (Lane 0 critic and Lanes 1 to 5 writers) runs on Claude Opus 5.5 · high instead of Codex. His words: "why is it relying on codex? ive stated multiple times to use opus 5.5". Reviews stay Opus 5.5 · high, each a fresh read-only agent that did not write the diff.
- 2026-10-02, Lane 0 critique landed (Opus 5.5): 17 findings, rulings in `docs/runs/2026-10-results-tab/decisions/2026-10-02-lane0-rulings.md`, relayed to the running lanes. Anthony's answer on C5 (privacy): "dont hide anything". Work projects are shown by name on every tab, overriding this plan's "Privacy" definition and Lane 1 acceptance 3.
- 2026-10-02, landing reviews (each a fresh Opus 5.5, read-only) and corrections:
  - L2 (3 findings, fixed, confirmed by the coordinator).
  - L4 (2 findings, fixed).
  - L5 (3 findings plus the transcript double count, fixed).
  - L3 (3 medium, fixed with Anthony's baseline approval).
  - L1 (4 material findings, fixed, then a confirmation review; its one remaining finding was fixed by the coordinator in 732c487).
- 2026-10-02, merges.
  - Dashboard: L2 and L4 at f798aa6 and ebc9cff (main before was 8097e76), L3 at 64d57d6 (main before was 951953b), L1 at 5629e34 (main before was b58cbb1).
  - `/Users/anthony/.claude`: L5 at 0cbc625 (before 3abb6c0), including the audit trust-list fix 367db0c.
  - `/Users/anthony/.claude/skills`: L5 at 04f37a2 (before 3c41162), then the agy guide update 803b824.
  - Projects index: weekly report link 2bf24e5 and index line f4c904c.
  - Rollback per repo: `git revert -m 1 <merge commit>`.
- 2026-10-02, release (straight replace): collector restarted with `launchctl kickstart -k gui/$UID/com.anthony.ai-usage-collector`. Checks:
  - Full suite 916 pass, 0 fail. `lane-launch.mjs --check` 137 OK, `pool-preflight.mjs --check` 57 OK, `test-ledger-from-transcript.sh` 14 pass, `test-audit.sh` passed.
  - Split checker OK; journeys 7 of 7 and 10 of 10 against the new baseline. Database `quick_check` ok.
  - Live: `/api/results` returns 200. The row "Exploring / Haiku 4.5 / all efforts" was hand-checked against the ledger: 74 jobs, 73 first try, median 2.0 min, matching. Two more rows were hand-checked by the Lane 1 reviewer.
  - The Results tab renders on desktop and at 375 px with no console errors and no sideways scroll.
  - Advisor: rules version `opus-only-2026-10-02`, 0 smaller-Claude recommendations.
  - Lane Planner tray: Opus 5.5, GPT-6 Luna, Sol and Astra, and Gemini 3.8 Flash only.
- 2026-10-02, ledger rows added for all 12 Opus 5.5 agents in this run (section `2026-10-results-tab/<lane>`).
- 2026-10-02, completion review (fresh Opus 5.5, read-only, all four repos). Two findings, both fixed and re-released:
  - (1) Lane 5's new `not-recorded` effort and model values were not treated as missing by the Results parser.
  - (2) Cold requests block the collector for several seconds (90 days 7 to 11 s live). The results cache is now 10 minutes, and the HANDOFF figure is corrected.
  - Also: sub-cent costs now read "under $0.01", and the manual's upper-bound wording is corrected.
  - After the fix: suite 917 pass. Live cold timings were 7 days 1.5 s, 30 days 2.2 s and 90 days 6.9 s; cached 0.01 s.
  - No credentials or PHI in any diff (reviewer scan).
  - Open: a faster 90-day query (likely a covering index on usage_events) is a follow-up. Done 2026-10-02, see the next entry.
  - The live `~/.codex/config.toml` still trusts two deleted folders, so the live audit warns. This is Anthony's settings file.
- 2026-10-02, follow-up: faster cold requests (Opus 5.5, one chat).
  - New covering index `idx_events_results` on usage_events (provider, session_id, model, is_subagent, substr(ts, 1, 13), ts, input, output, cache_creation), added through `schema.sql`; `computeChats` reads it with `INDEXED BY`, so the 90-day query streams the index with no table lookups and no sort (about 0.1 s instead of about 1.3 s on a copy).
  - Proof: full JSON (body and debug month totals) for 7, 30 and 90 days byte-identical before and after on a copy of `data/usage.db`, with the same ledger, prices and clock.
  - Live cold 90 days: 6.4 s before, 1.8 to 3.5 s after; 30 days 2.3 s to about 1 s. Each fresh computation now logs its time.
  - The rest of the gap to 1 s is the LaunchAgent's `ProcessType` `Background`: the same computation is about 0.2 s at normal priority. Changing it is Anthony's call.
  - Anthony said "switch it": collector LaunchAgent `ProcessType` is now `Standard` (template and installed plist, reloaded with bootout and bootstrap). Live cold: 90 days 0.8 s, 30 days 0.12 s, 7 days 0.08 s.
  - Checks: suite 918 pass, `node --check` on changed files, `quick_check` ok.

## Decisions log

Interview of 2026-10-01 (planning chat, Claude Opus 5.5). Gate phrase: "I'm ready to plan".

| # | Decision | Choice |
|---|---|---|
| 1 | What work counts | Both, two sections: helper jobs with success rates; everyday chats with time and cost only |
| 2 | How cost is shown | Both dollars and % of weekly limit, split by model-weighted tokens (not by time, as the AI OS did) |
| 3 | Plan prices | Claude Max $200, ChatGPT Pro $100, Google AI Pro about $20 (not confirmed, default); all editable on the tab |
| 4 | Grouping | Job type, then model and effort; project filter; 7/30/90-day switch |
| 5 | Lane Planner | Track-record badges on model cards, plus the model list updated to today's models |
| 6 | Advisor | Effort advice plus right-tool advice; never a smaller Claude model |
| 7 | Missing data | Fix logging going forward; past gaps shown as "not recorded", never estimated |

Defaults stated at the gate and accepted: work projects hidden as in the weekly report; 5-job minimum before a rate shows; straight replace release; Codex builds and Opus 5.5 reviews per the routing table (superseded 2026-10-02: Opus 5.5 built every lane, see the Build log); start after the Codex refill (superseded: started 2026-10-02 on Opus 5.5); one weekly-report line linking to the tab.

Pushback recorded, Anthony proceeded: badges will be thin for current models for a few weeks and never borrow older versions' numbers; Gemini dollar figures are an upper bound because Antigravity reports no per-chat usage; weekly-limit share per job is an estimate labeled "about".

Plan-attack resolutions (Lane 6, 2026-10-02). Full table: `docs/runs/2026-10-results-tab/decisions/2026-10-02-lane0-rulings.md`.

- C1 to C4 and C6 to C17: accepted and done as ruled there. C17's stale wording is fixed in this file.
- C5 (privacy): rejected by Anthony, "dont hide anything". No project is hidden on any tab. This overrides the "Privacy" definition above and Lane 1 acceptance 3.
- Found by the landing reviews and fixed before release:
  - The current month's price is prorated by the share of the month gone.
  - Claude helper usage is taken from the dashboard's own subagent records, because the log over-counted about 1.75x. The log writer is fixed going forward.
  - Codex resumes count only what each run adds.
  - agy rows' cache reads are handled.
  - Rows shifted one column are malformed.
  - Chats' weekly share is a per-week average.
  - The badge falls back to the "all efforts" record when one effort has under 5 jobs.
  - Opus 5.5 writing with a fresh Opus 5.5 reviewer is not flagged.
  - The Advisor keeps Claude building work on Opus 5.5 and never moves writing people read off Claude.
  - pool-preflight refuses retired models.
- Lane Planner reference screenshots: a new dated set at `docs/runs/2026-10-results-tab/baseline/fixed/`, approved by Anthony ("Save new reference, keep old"). The September set is kept as history.
- Antigravity read permission: Anthony said "it can read all". Claude Code's safety check refused the coordinator's edit to `~/.gemini/antigravity-cli/settings.json`, so it is left for Anthony.
