# Data sources (the exact contracts this app depends on)

This file records where every number on the dashboard comes from, so a future session can
re-verify or repair quickly if a source changes. Last verified: 2026-08-21 on this Mac.

## Copilot personal AI credits (November 16, 2026)

`collector/providers/copilot.js` uses GitHub's [personal AI-credit usage report](https://docs.github.com/en/rest/billing/usage#get-billing-ai-credit-usage-report-for-a-user): `GET /users/{username}/settings/billing/ai_credit/usage`, with the requested UTC month and API version `2026-03-10`. The existing GitHub CLI login reads its token from the keyring. Anthony approved the required `user` scope and completed authorization. No credentials are stored in the project.

Copilot credit consumption sums `grossQuantity`, including plan-covered usage. `netQuantity` measures charged usage and cannot establish remaining included credits. Non-Copilot products are excluded. Malformed reports, negative quantities, unknown units and reports for another period are rejected. Polling is every ten minutes.

The included allowance of 7,000 was verified in account billing for November 2026. The source does not return the included allowance. Configuration therefore pins verification to that month. A later month without new verification shows consumption with an unknown balance, never a fabricated allowance. Remaining equals max(0, verified allowance minus used credits). Monthly credits reset on the first day at 00:00 UTC, as [documented by GitHub](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing). Missing scope or access displays **Connect billing**. Additional paid usage stays disabled.

## Antigravity model catalog (November 16, 2026)

The existing quota sources below still own usage and reset times. Separately, supported `agy models` supplies current model labels, cached for ten minutes, including Hydrogen, Argon and Flash. Listing a model does not authorize automatic delegation to it. Routine delegation uses `gemini-4-hydrogen-medium`, harder analysis uses Argon, and Flash is a fallback. Catalog refresh never renews quota timestamps or turns expired quota into capacity. No Gemini CLI credentials or conversation history were removed when the standalone package was uninstalled.

## Claude — official limit percentages (authoritative)

- `GET https://api.anthropic.com/api/oauth/usage`
- Headers (all three required):
  - `Authorization: Bearer <accessToken>`
  - `anthropic-beta: oauth-2025-04-20`
  - `User-Agent: claude-code/<version>` — without a claude-code UA the request lands in an
    aggressively rate-limited bucket and 429s persistently.
- Response: legacy named buckets such as `five_hour`, `seven_day`, `seven_day_opus`, and
  `seven_day_sonnet`, plus the current `limits[]` list. Current entries use `kind:
  session`, `weekly_all`, or `weekly_scoped`, with `percent`, `resets_at`, and (for a
  scoped limit) `scope.model.display_name`. The collector maps the account-wide session
  and weekly entries plus a closed list of known friendly model names (including Fable).
  Unknown top-level objects and unknown model/capacity codenames are deliberately ignored;
  on 2026-08-21 an internal `nimbus_quill` object was present but was not a user-facing
  plan or model limit. `extra_usage {is_enabled, monthly_limit, used_credits,
  utilization}` remains passthrough metadata.
- These numbers cover the whole shared pool: claude.ai web, mobile, desktop, and Claude Code.
- Token: macOS Keychain, service `Claude Code-credentials`, **account `$USER`**, JSON field
  `claudeAiOauth.accessToken`; `claudeAiOauth.expiresAt` is epoch-ms (~1 hour life).
  **We never refresh it** — Claude Code owns the refresh token; we go stale and wait.
- ⚠️ **Always look it up with `-a`, never by service name alone.** The service name is not
  unique: other flows (MCP OAuth) create additional items under the *same* name with a
  different account, holding only `mcpOAuth`. `find-generic-password -s <service> -w`
  returns one arbitrary match, so the account-less form silently reads the wrong item —
  that is exactly what broke this provider from 2026-08-05 to 2026-08-07 and produced a
  bogus bug report against Claude Code (`data/anthropic-keychain-bug-report.md`).

  ```bash
  # right — resolves the login
  security find-generic-password -s "Claude Code-credentials" -a "$USER" -w

  # wrong — may return an MCP-only item that shares the service name
  security find-generic-password -s "Claude Code-credentials" -w
  ```

  To see every item sharing the name (attributes only, reads no secret, raises no prompt):

  ```bash
  security dump-keychain | grep -B6 '"svce"<blob>="Claude Code-credentials"' | grep '"acct"'
  ```
- Poll no more often than every 180 s; honor Retry-After on 429.
- Caveat (observed upstream, June–July 2026): weekly allocations have refreshed on
  irregular cadences; treat `resets_at` as display data.

## Claude — statusline snapshot (authoritative fallback; primary in practice)

- Live finding (2026-07-15): the Keychain token only refreshes when the `claude` CLI is
  used. Anthony works through the desktop app, whose auth is internal — so the OAuth
  endpoint can 401 for days at a time. Mitigation: Claude Code's official statusline hook.
- `statusLine` in `~/.claude/settings.json` runs `scripts/claude-statusline.js` during every
  Claude Code session; Claude Code pipes a JSON object to stdin that includes
  `rate_limits: {five_hour: {used_percentage, resets_at}, seven_day: {...}}`
  (`resets_at` = epoch seconds; documented at code.claude.com/docs/en/statusline; known to
  be intermittently absent — hence dual-source).
- The script writes `data/claude-ratelimits.json` (`{capturedAt, rate_limits}`) atomically;
  `claude.js` uses it whenever the OAuth endpoint rejects auth. Freshness = capturedAt.
- **Live finding (2026-07-16): the desktop app's statusline payload fabricates
  `five_hour.resets_at`.** Two independent snapshots (Claude Code desktop 2.1.145) both had
  `resets_at` = capturedAt + exactly 3600.0s, while the desktop's own usage panel showed a
  different, real reset time. So treat statusline `resets_at` as "valid for about an hour",
  NOT as the true window end. The expired-window handling (status-writer `isExpiredWindow`)
  makes this safe: once that hour passes the % is dropped to "–" instead of shown as current.
- **Live finding (2026-07-16): the desktop app runs the statusline hook only sporadically**
  (observed gaps >70 min during an active session; a terminal `claude` session refreshes it
  every ~60s). During desktop-only use the snapshot can lag an hour or more — the dashboard
  and menu bar must (and now do) say so rather than presenting the old % as current.
- **Live finding (2026-07-17): the desktop payload can FREEZE entirely.** `five_hour
  used_percentage` sat at exactly 75.0 for 28+ hours across 19 snapshots while heavy usage
  continued — the desktop pipes a cached value. And because each snapshot's fabricated
  resets_at moves an hour forward on every write, `isExpiredWindow` alone can never catch
  it. Mitigations now in place: (1) `isFabricatedReset` (claude.js) detects the
  capturedAt+3600s±90s signature and nulls resetsAt (no fake countdown, and expiry stops
  being fooled); (2) freeze detection (status-writer `detectSuspectWindows`): utilization
  unchanged for > `frozenAfterHours` (config, 6) while local usage_events kept flowing →
  window flagged `suspect`, rendered "–%" and excluded from menu bar % and alerts;
  (3) a plain-English `hint` tells Anthony the one healing action — run `claude` in
  Terminal once, which refreshes the Keychain token so the real OAuth numbers (incl.
  weekly + per-model windows) come back on their own. The statusline file now MERGES
  buckets (per-bucket capturedAt; a seven_day seen once survives five_hour-only payloads).

## Claude — auto-refresh (added 2026-07-17, keeps the OAuth path real-time)

- **Problem this solves**: the Keychain access token (service `Claude Code-credentials`)
  only gets refreshed when the official `claude` CLI runs, and this app is never allowed
  to refresh it itself. Without something running `claude` periodically, the token
  expires (8-hour life) and the oauth_api source above goes dark until Anthony happens to
  use Terminal — leaving the statusline fallback as the only live data for hours at a time.
- **Fix**: `scripts/refresh-claude-auth.sh`, installed as LaunchAgent
  `com.anthony.ai-usage-claude-refresh` (`scripts/launchd/com.anthony.ai-usage-claude-refresh.plist.template`,
  `StartInterval` 4 hours + `RunAtLoad`) by `scripts/install.sh` (now sets up three
  LaunchAgents total). The script reads `expiresAt` from the Keychain entry; if more than
  5 hours remain it does nothing; otherwise it runs `claude -p "ok" --model haiku` — a
  throwaway one-word prompt whose only real purpose is to make the CLI use its refresh
  token to mint a fresh access token. **This means a tiny Haiku request shows up in
  Claude's own per-model usage roughly every 4 hours** — expected and harmless (a few
  tokens), not a bug if you notice a small recurring Haiku entry in the token breakdowns.
- **Collector-side kick**: `collector/lib/claude-auto-refresh.js` — when the collector's
  own Claude poll hits an auth failure, it also asks launchd to kickstart the same
  LaunchAgent immediately (`launchctl kickstart gui/<uid>/com.anthony.ai-usage-claude-refresh`),
  capped to once per `cooldownMin` (config, default 60) so a genuinely revoked login
  can't cause a kickstart loop on every ~180s poll. The collector still never touches the
  Keychain or the refresh token directly — it only ever triggers the one tool allowed to.
- **Kill-switch**: `providers.claude.autoRefresh.enabled` in `config/config.json`
  (`{enabled, intervalHours: 4, cooldownMin: 60}`). Set `enabled: false` to fully disable
  both the schedule and the collector-triggered kickstart without touching code.
- **Net effect**: with the token refreshed roughly every 4 hours against its 8-hour life,
  Claude's official numbers should now stay live continuously with zero manual action —
  the old advice to "run `claude` once in Terminal" is now a fallback for if things still
  look stuck after several hours, not the routine fix.

## Claude — per-model / per-project token detail (measured locally)

- Files: `~/.claude/projects/<project-slug>/<session-uuid>.jsonl` and
  `~/.claude/projects/<project-slug>/<session-uuid>/subagents/agent-*.jsonl`.
- Lines with `"type":"assistant"` carry: `model`, `timestamp` (ISO UTC), `requestId`, and
  `message.usage`: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`,
  `cache_read_input_tokens`, `cache_creation.{ephemeral_1h_input_tokens,ephemeral_5m_input_tokens}`,
  `server_tool_use.{web_search_requests,web_fetch_requests}`. Extra fields exist
  (`service_tier`, `iterations`, `speed`, `inference_geo`) — the collector preserves
  `speed`/`service_tier` as the native speed mode in `turn_metrics` when present.
- A top-level `effort` field, when present, is stored as the turn's reasoning effort.
  Claude's local records currently do not expose reliable numeric turn duration or
  time-to-first-token fields, so those cells remain blank rather than being guessed.
- Streaming writes the same `requestId` repeatedly with growing usage — last line wins.
- Project slug = cwd with `/` replaced by `-`; prefer the line's `cwd` field when present.

## Codex — limit percentage + reset (authoritative, offline)

- Files: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`.
- **Live finding (2026-07-17): rate_limits is a GLOBAL account value but each parallel
  session's file carries it only as-of that session's last server round-trip.** With 5+
  sessions open, picking one file by mtime let idle sessions' old values (56%) beat the
  active session's real value (89%) → the displayed weekly "flapped". Fix: scan all
  rollout files modified within `scanHorizonHours` (48), pick the snapshot with the newest
  EMBEDDED line timestamp; files with no rate_limits yet (brand-new sessions) are skipped,
  never fatal.
- Last `{"type":"event_msg","payload":{"type":"token_count", ...}}` with non-null
  `payload.rate_limits`:
  - `rate_limits.primary/secondary`: `{used_percent, window_minutes, resets_at}` —
    `resets_at` is **epoch seconds**; `window_minutes` ≈300 → 5-hour, 10079/10080 → weekly,
    43200 → monthly (seen transiently 2026-07-14); `secondary` may be null (verified null
    on this Mac since 2026-07-15 — OpenAI currently supplies NO 5-hour window for this
    Plus account; primary = weekly).
  - `rate_limits.plan_type` (e.g. "plus"), `rate_limit_reached_type`; newer payloads also
    carry `limit_id`, `limit_name`, `credits{has_credits,unlimited,balance}`,
    `individual_limit` — tolerated, ignored.
  - `payload.info`: `total_token_usage` / `last_token_usage`
    (`input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens`),
    `model_context_window`.
- Optional freshness fallback (config `providers.codex.networkFallback`): disabled by
  default because this app is local-only. If explicitly enabled, it calls
  `GET https://chatgpt.com/backend-api/wham/usage` with
  `Authorization: Bearer <tokens.access_token>` + `ChatGPT-Account-Id: <tokens.account_id>`
  from `~/.codex/auth.json` (the Codex CLI itself polls this endpoint), with a bounded
  five-second timeout.

## Codex — per-model attribution (measured locally)

- Same rollout files. The active model is recorded per turn:
  - `{"type":"turn_context","payload":{"model":"gpt-5.6-sol", ...}}`
  - `{"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{"model":...}}}`
    fires on mid-session model switches.
- Attribute each `token_count` delta (vs the previous `token_count` in the same file) to the
  current model. `session_meta.payload` carries the session `cwd` for per-project attribution.
- `sub_agent_activity` events mark subagent work.

The same parser also records one `turn_metrics` row for each completed Codex turn. The
raw model id is retained; the display catalog maps it to one of the independent labels
`GPT-6 Luna`, `GPT-6.1 Sol`, `GPT-6 Astra`, `GPT-5.6 Sol`, `GPT-5.6 Terra`, `GPT-5.6
Luna`, `GPT-5.5`, `GPT-5.4 Mini`, `GPT-5.3 Codex Spark`, or `Internal auto review`. Effort comes from the turn context or applied
thread settings, speed mode comes from the service tier when available, and
`task_complete` supplies the turn duration and first-token time. Output tokens per
second use the locally measured generation interval after the first token; they are
measurements, not an OpenAI performance promise.

## Antigravity — quota percentages + resets (authoritative, verified live 2026-09-03)

Sources, tried in order by `collector/providers/antigravity.js`:

1. **Local language-server RPC (`local_rpc`, primary — live, no login needed).**
   The running Antigravity IDE ships its own background "language server" process that
   answers quota questions on localhost. Discovery each poll (cached until it fails):
   - `ps -axww -o pid=,command=` → every line running a binary named `language_server`
     or the older `language_server_macos` AND carrying an Antigravity `--app_data_dir`
     (`antigravity-ide` first, then plain `antigravity`). Extract pid + the
     `--csrf_token` value (NEVER logged or persisted). Each candidate is tried in turn.
     **Live finding (2026-09-03): Antigravity 2.12 renamed the binary.** It now runs
     `/Applications/Antigravity.app/Contents/Resources/bin/language_server` with
     `--app_data_dir antigravity`. Matching only the old `language_server_macos` name
     made discovery fail silently on every poll, so every reading fell through to the
     cached `state_vscdb` snapshot and could sit hours behind the truth. Match the
     binary name at a path boundary and keep the `--app_data_dir` guard, which is what
     keeps another vendor's identically named language server out.
   - `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>` → candidate ports. One port is
     HTTPS-only and rejects plain HTTP with a 400 — the provider just tries the next.
   - `POST http://127.0.0.1:<port>/exa.language_server_pb.LanguageServerService/GetUserStatus`
     headers `Connect-Protocol-Version: 1`, `Content-Type: application/json`,
     `X-Codeium-Csrf-Token: <csrf>`, body `{}`.
   - **The quota windows come from a second RPC on the same port:**
     `RetrieveUserQuotaSummary`, same headers and empty body. This is the RPC behind the
     IDE's own limits panel, and it supplies the IDE's weekly limits.
     Response: `response.groups[]`, one group per model family
     (`Gemini Models`, `Claude and GPT models`), each with `buckets[]` of
     `{bucketId, window: "weekly" | "5h", remainingFraction, resetTime}` —
     `gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`. Verified live 2026-09-03
     against the IDE's own panel: Gemini weekly 83% remaining, Gemini 5-hour 0%
     remaining, Claude/GPT weekly 55% remaining, Claude/GPT 5-hour 100% remaining.
     `GetUserStatus` is still fetched, for the plan name, the credit pools, the model
     names listed under each bar, and as the 5-hour-only fallback if this RPC fails.
   - `GetUserStatus` response: `userStatus.cascadeModelConfigData.clientModelConfigs[]`, each
     `{label, quotaInfo: {remainingFraction, resetTime}}`, plus
     `userStatus.userTier.description` ("Google AI Pro").
     **`remainingFraction` is the fraction REMAINING** — utilization = (1 − remaining) × 100.
     Proto3 JSON omits zeros: quotaInfo with a resetTime but NO remainingFraction means
     0 remaining (100% used). Verified against a live capture and the cached protobuf's
     field numbers (field 1 = remainingFraction, field 2 = resetTime).
2. **Antigravity CLI (`agy_cli`, live fallback).** Antigravity 2.34's desktop process
   no longer advertises the credential used by the old local RPC integration. The collector
   opens the signed-in CLI's [`/usage` panel](https://antigravity.google/docs/cli/commands/usage)
   and reads the four quota buckets through the [documented status line](https://antigravity.google/docs/cli/statusline/).
   The existing collector attempts this refresh every five minutes when the IDE source is
   unavailable. The probe has a temporary workspace and session-only preferences. It reads
   quota without sending a model prompt. Weekly changes from this source remain unattributed.
3. **Cached snapshot in `state.vscdb` (`state_vscdb`, final fallback).**
   `~/Library/Application Support/Antigravity IDE/User/globalStorage/state.vscdb`
   (SQLite), ItemTable key `antigravityUnifiedStateSync.userStatus`. Value decodes as
   base64 → wrapper protobuf → an inner base64 string → the UserStatus protobuf:
   field 33 = model container, its repeated field 1 = models, per model field 1 = label,
   field 15 = quota `{field 1: float32 remainingFraction, field 2: Timestamp{seconds}}`.
   **Live finding (2026-07-17): the on-disk nesting got deeper.** A newer Antigravity
   build wraps the base64 UserStatus payload inside extra plain-protobuf envelope layers
   before you even get to the base64 string — `findUserStatusFields()` in
   `antigravity.js` now recursively descends into any wire-2 field that itself parses as
   protobuf (not just fields that decode as base64 text), so it can reach the payload
   regardless of how many envelope layers the IDE currently uses. Older on-disk layouts
   (payload at the top level) still work too — nothing about the old path was removed.
   **Live finding (2026-07-17): a closed-IDE snapshot is not "stale," it's the truth.**
   Antigravity's quota only changes while the IDE is actually running, so a cached
   snapshot from a closed IDE is still the accurate current value — it isn't out of date
   just because its mtime is old. `lastSuccessAt` therefore reflects when the collector
   *read* the file (so the app doesn't wrongly flag it stale), while a separate
   `meta.snapshotAt` carries the file's real mtime, shown to Anthony as an honest "as of
   &lt;time&gt;" caption in the menu-bar tooltip. Any individual window whose `resetTime`
   has actually passed since the snapshot was taken is still correctly shown "–%"
   (expired) by the existing expired-window logic — this fix only stops a fresh-but-old
   snapshot from being mislabeled, it doesn't change how expiry itself is detected.
   **SECURITY: state.vscdb also stores OAuth refresh tokens under other keys. The
   provider reads ONLY the userStatus key and never logs token material.**

Quota buckets (verified live): all Gemini variants share ONE pool; Claude Sonnet/Opus
(Thinking) + GPT-OSS share a SECOND pool. Windows carry a `models: [...]` list so the
dashboard can show which models share each bar. Resets are ~5-hour rolling windows on
Google AI Pro; no weekly window exists in the cached payload. There is no
per-request token stream, so `collectEvents` returns empty — the quota bars are the
authoritative measure.

**Accuracy correction (2026-08-21):** a short-lived regression synthesized weekly
Gemini and Claude/GPT windows even though neither source publishes them. Those rows are
no longer created. The history API suppresses the fabricated series while preserving the
raw SQLite rows for audit/recovery. It similarly starts Claude Fable history at the first
real, provider-supplied non-zero observation instead of graphing the former synthetic 0%.

**Gemini-first ordering (added 2026-07-17):** `bucketWindows()` used to sort the two
pools alphabetically by key, which put `claude_gpt_bucket` before `gemini_bucket` — the
opposite of what Anthony wants surfaced. It now uses an explicit rank
(`gemini_bucket` → 0, `claude_gpt_bucket` → 1, any other mixed bucket → numeric order
after that) so the Gemini pool always sorts first. This is also what the menu bar's
Antigravity "A %" figure and the dashboard's Overview card now display by default —
previously they showed whichever pool had the higher max utilization.

Monthly credit pools (added 2026-07-17, audit finding): the RPC response also carries
`planStatus.planInfo.monthlyPromptCredits` / `planStatus.availablePromptCredits` (and the
flow-credit pair). `extractCredits` maps them to `meta.credits` → shown as a clearly
labeled "Monthly credits" section on the Antigravity tab only — deliberately NOT windows,
so a ~99%-consumed monthly pool can't pin the menu bar "A" percentage or fire permanent
alerts. Reset date is not published (billing month). Semantics were UNVERIFIED for the
g1-pro tier at ship time (may be a vestigial Windsurf-lineage field) — the UI carries a
caution sentence until a live decrement is observed; community reference:
skainguyen1412/antigravity-usage `used = monthly - available`.

## Weekly per-model token breakdown (added 2026-07-17)

The right-click detail card's "This week by model" list (`providers.<name>.weeklyModels`
in `status.json`) is measured locally, not an official per-model quota figure.

- **Source table**: `daily_rollups` (same table the History tab's 90-day chart reads),
  queried by the new `weeklyModelTotals(db, provider, sinceDay)` in `collector/lib/db.js`
  — `SUM(input) + SUM(output)` per model, for rows on or after a given local calendar
  day. Cache tokens (`cacheRead`/`cacheCreation`) are deliberately excluded, matching how
  `today`'s totals are described elsewhere in this file.
- **Weekly cutoff logic** (`weeklyWindowCutoffDay` in `collector/lib/status-writer.js`):
  the cutoff day is that provider's own weekly limit window's `resetsAt` minus 7 days
  (Claude's `seven_day` window key, Codex's `secondary` window key) — so "this week"
  always lines up with the provider's real weekly reset, not the calendar. Falls back to
  a rolling 7-days-ago from `now` when no weekly window with a live `resetsAt` exists
  (e.g. Claude on the statusline-fallback source, which can report a null `resetsAt`).
- **Per-provider availability**:
  - **Claude and Codex**: populated. Codex always lists the ten catalog labels
    independently, with 0 tokens when unused this week. Unknown raw model ids also get
    separate rows; no model is folded into `"Other"`. Claude lists whatever models have
    rows, biggest-first.
  - **Antigravity**: `weeklyPercent` instead of `tokens`, because Antigravity publishes
    no token counts at all. Each figure is that model's sampled share of Antigravity's
    weekly limits (added 2026-09-03, at Anthony's request). Every poll compares each
    pool's exact weekly `remainingFraction` with the previous reading and credits the
    drop to the model the IDE had selected, resolved from
    `defaultOverrideModelConfig.modelOrAlias` through `clientModelConfigs`. Three rules
    keep it honest: a drop is credited only when the selected model actually draws on the
    pool that moved, a movement smaller than 0.05 percentage points is provider rounding
    rather than usage, and a changed weekly reset re-baselines instead of counting the
    refill. Anything it cannot place is kept as a visible "Not attributed" row, so the
    rows still account for everything the pools lost. Tables:
    `antigravity_quota_attribution` (per week, pool, model) and
    `antigravity_quota_cursor` (last reading per pool), both in `schema.sql`. **This is an
    attribution, not a per-request measurement** — it can misplace usage if the model is
    switched mid-run, and the quota bars remain the authoritative figure. Only the live
    RPC path feeds it; the cached vscdb snapshot carries neither a weekly reading nor a
    selection, so a poll served from it records nothing.
- Model names use a copy of the dashboard's `formatModelName` ported into
  `status-writer.js`, kept in sync by hand — if the dashboard's naming logic changes,
  update both.
- `tests/weekly-models.test.js` covers the Codex named-set/Other-folding, the Claude sort
  behavior, the cutoff-day math, the no-db case, and Antigravity's sampled attribution
  (baseline, wrong-pool refusal, refill, rounding, week rollover, and the published rows).

## Turn-level effort and speed measurements (added 2026-08-03)

`turn_metrics` is intentionally separate from `usage_events`: a provider can reveal
token usage on one line and completion timing on a later line, and the upsert merges
those facts without duplicating a turn. The dashboard endpoint
`/api/performance?days=30` groups the table by provider and raw model id, then adds the
standard display label. It reports turn count, output tokens, effort counts, native
speed modes, average first-token time, average duration, and average output tokens per
second. Missing provider fields are shown as `—`.

The historical replay command is `node collector/main.js --backfill`. It scans the local
Claude and Codex transcripts with a full-scan parser, updates the existing database,
and sets `turn_metrics_backfill_v1` only after all enabled providers finish. A later
run is a guarded no-op, so it is safe to repeat after an interrupted or completed
maintenance pass.

## Reset notifications (added 2026-07-17)

Separate from the 80%/95% threshold alerts (which fire as usage climbs), this is a
"you're good to go" notification that fires when a maxed-out limit resets and becomes
usable again.

- `collector/lib/notify.js`'s `checkResetNotifications`, called every collector cycle from
  `main.js`'s `refreshStatus`, right alongside the existing threshold check.
- **Binding window logic**: for each provider, the "binding" window is whichever window
  actually determines whether the service is usable right now — Weekly if Weekly is
  maxed, else the 5-hour/account window. A reset of a non-binding window (e.g. Claude's
  5-hour resetting while Weekly is still maxed) does not count as "freed up" and does not
  fire a notification.
- **`reset_arm` table** (new in `collector/lib/schema.sql`): one row per
  provider+window key. A row is written ("armed") the moment that window's binding state
  becomes maxed (~100% used). On a later cycle, if the same window is observed
  no-longer-maxed, the arm is cleared and exactly one notification fires for that
  reset — the table is what makes the notification "fire once per reset" rather than
  repeating every poll cycle.
- **Delivery**: a native macOS notification with the text "‹Provider›'s ‹Window› limit has
  reset — you're good to go." *(Changed 2026-07-30: delivery is now the "AI Usage" app via
  `notify-queue.json`, not `osascript` — macOS attributes osascript banners to Script
  Editor. `notifications.delivery` selects between them; see PROGRESS.md.)*
- **Kill-switch**: `notifications.notifyOnReset` in `config/config.json` (default
  `true`). Set to `false` to disable this notification entirely without touching code;
  the 80%/95% threshold alerts are unaffected either way, since they're a separate code
  path.
- **Rolling estimates are not resets.** An unused Codex model allowance can be returned
  as a fresh "resets in one week" estimate on every poll. The detector re-bases that
  moving timestamp and requires a substantial advance for a provider that supplies its
  window length, so an estimate never becomes a repeated reset pop-up.
- Covered by `tests/notify.test.js` (arm-on-maxed, clear-and-fire-on-reset,
  binding-window selection, kill-switch behavior).

## Helper-run usage log and the Results tab (added 2026-10-02)

The Results tab (`GET /api/results`, code in `collector/results/`) reads the shared usage
log `/Users/anthony/Projects/docs/orchestrator-ledger.csv` (read only), one row per helper
run, written by `~/.claude/skills/codex-dispatch/scripts/ledger-append.sh`,
`ledger-from-transcript.py` and `~/.claude/scripts/lane-launch.mjs --collect`.

- **Rows:** the last row per `dispatch_id` and `attempt` wins. Setup, running, stub and
  malformed rows are skipped and counted. Retries share a family (the `-rN` suffix is
  stripped); a resume of the same attempt is not rework.
- **Job type** comes from `role` (legacy `luna`, `sol`, `terra` and `reviewer` are
  mapped as the weekly report maps them). Outcomes `pass`, `success`, `landed` and `ok`
  are passes.
- **Usage:** weighted the same way the dashboard weights chats
  ((uncached input + output x 4) x model weight from `config/config.json`). Claude helper
  usage is taken from the dashboard's own subagent records when the helper can be
  matched (the log over-counted Claude helper tokens about 1.75x before 2026-10-02);
  unmatched Claude helpers and all Gemini rows are upper bounds. Codex resumes on one
  thread count only what each run adds. agy rows report input without cache reads.
- **Dollars:** each provider's monthly price (editable, stored in
  `data/subscription-prices.json`) is shared over that month's total weighted usage,
  local calendar months, today's prices for every month, and the current month prorated
  by the share of the month gone.
- **Weekly limit share:** weighted usage over an estimated weekly budget built from that
  provider's own weekly window (Claude `seven_day`, Codex `primary`). Shown only when that
  window is at least 10% used and not yet past its reset.
- **Chats:** dashboard sessions, minus logged Claude helper subagent usage and Codex
  sessions that are themselves logged helper runs, so nothing is counted twice.
- **Projects:** every project is shown by name (Anthony, 2026-10-02); spellings of the
  same project are grouped. Section, dispatch id and notes text are never sent to the
  page.

## Gemini (stretch, not yet enabled)

- `POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` with Bearer from
  `~/.gemini/oauth_creds.json`; buckets `{remainingFraction, resetTime, modelId}`.
  May require `v1internal:loadCodeAssist` (`metadata.ideType: "GEMINI_CLI"`) first.
- Left disabled: Antigravity now covers the Google side with a verified local source.

## Reference implementations consulted

steipete/CodexBar, robinebers/openusage, tddworks/ClaudeBar, ryoppippi/ccusage (+@ccusage/codex).
Antigravity: skainguyen1412/antigravity-usage (local-RPC dual fetch), wusimpl/AntigravityQuotaWatcher,
n2ns/antigravity-panel.
