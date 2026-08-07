# Provider contract

Every provider is ONE file in this directory exporting two async functions. `main.js`
schedules them; `lib/db.js` persists results. Adding a provider = adding one file and a
config flag. No provider may import another provider or any dashboard code.

```js
export async function collectLimits(ctx)
// -> { windows: [LimitWindow], meta: { plan, model?, contextWindow?, extraUsage? }, source: string }
// source: "oauth_api" | "session_jsonl" | "wham_api" | "quota_api" | "local_rpc" | "state_vscdb"
// throws ProviderError

export async function collectEvents(ctx, cursors, options?)
// -> { events: [UsageEvent], cursors, sessionMeta?, turnMetrics? }   // caller persists cursors
```

`sessionMeta` (OPTIONAL — omit or return `{}` when the source has no session-feature
detail) carries advisor enrichment extracted from the SAME newly-read transcript lines,
keyed by sessionId:

```js
sessionMeta = {
  [sessionId]: {
    toolCalls: int,        // count of tool-call blocks in the new lines (additive)
    files: string[],       // file paths edited (Edit/Write/MultiEdit/NotebookEdit); DB dedupes
    subagentIds: string[], // distinct subagent transcript ids seen; DB dedupes
    firstPrompt: string|null // earliest real human prompt (top-level only), <=500 chars
  }
}

```

`turnMetrics` (OPTIONAL) carries one completed or observed turn measurement per stable
turn id. The collector stores it separately from token events so it can safely backfill
old transcripts and update a partial record when a later line supplies timing data:

```js
turnMetrics = [{
  provider: string,
  turnId: string,
  sessionId: string|null,
  project: string|null,
  model: string|null,             // raw provider id
  effort: string|null,
  speedMode: string|null,
  startedAt: string|null,
  completedAt: string|null,
  durationMs: int|null,
  timeToFirstTokenMs: int|null,
  outputTokens: int,
  outputTokensPerSec: number|null, // measured, not an official guarantee
  source: string
}]
```

Codex derives duration, first-token time, and output speed from its `task_complete`
events. Claude contributes effort, native speed mode, and output tokens when those are
present, but its local usage records do not currently expose numeric turn timings.

The caller (`db.applyEnrichment`) maintains `sessions.files_edited` and
`sessions.subagent_count` as DISTINCT counts via the `session_files` / `session_subagents`
side tables (INSERT OR IGNORE), ADDS `toolCalls` to `sessions.tool_calls`, and writes
`first_prompt` once (earliest wins). Because `toolCalls` is additive, each transcript line
must be read exactly once — the byte-offset cursor guarantees that. A one-time re-enrichment
pass (`collector/advisor/enrich.js`, guarded by meta key `enrich_reenrich_v2`) zeroes those
columns and re-scans still-existing transcripts to back-fill sessions ingested before
enrichment existed. Claude implements `sessionMeta`; Codex omits it (its sessions keep
default features and classify at low confidence).

## Shapes

```js
LimitWindow = {
  key: string,            // "five_hour" | "seven_day" | "seven_day_opus" | "primary" | ...
  label: string,          // "5-hour" | "Weekly" | "Weekly Opus" ... (user-facing)
  utilization: number,    // 0-100 float. AUTHORITATIVE - never computed from local tokens
  resetsAt: string|null,  // ISO 8601 UTC. null when the source's reset time is
                          // untrustworthy (e.g. claude's fabricated statusline resets —
                          // see "claude.js specifics"); UIs render "no reset time" honestly
  windowMinutes: number?, // when the source provides it
  models: string[]?       // which models share this quota window — Antigravity only for now
}

// Downstream additions (status-writer, not providers): windows in status.json may gain
// `expired: true` (reset moment passed) or `suspect: true` (utilization frozen for
// > frozenAfterHours while local usage_events kept flowing — statusline source only).
// Provider blocks gain `source`, `hint` (plain-English user action, e.g. "run claude to
// refresh the login"), and `credits` (Antigravity monthly pools, meta.credits).

UsageEvent = {
  provider: string,       // "claude" | "codex" | "gemini"
  sessionId: string,
  project: string,        // cwd-derived; "codex" fallback when unknown
  model: string,          // exact model id, e.g. "claude-fable-5", "gpt-5.6-sol"
  ts: string,             // ISO 8601 UTC
  requestId: string,      // GLOBAL dedupe key (uuid fallback: `${sessionId}:${lineNo}`)
  input: int, output: int,
  cacheCreation: int, cacheRead: int,
  cacheCreation1h: int, cacheCreation5m: int,
  webSearch: int, webFetch: int,
  reasoningOutput: int,   // Codex reasoning tokens; 0 for Claude
  isSubagent: 0|1
}

ctx = {
  config,                 // parsed config.json
  log(level, msg),        // never log secrets
  secrets: {
    readKeychain(service, account?),
    //   -> Promise<string>. Spawns `security find-generic-password -s <service> [-a <account>] -w`.
    //   Async so a slow Keychain can't block the event loop. ALWAYS pass the account when it is
    //   known: a service name does NOT identify one item, and the account-less form returns an
    //   arbitrary single match — which is how an MCP-only entry shadowed the real Claude login.
    listKeychainEntries(prefix),
    //   -> Promise<Array<{service, account}>> for services starting with prefix. PAIRS, not bare
    //   names: several items can share one service name, and a Set of names hides that. Uses
    //   attribute-only `dump-keychain` — reads no secret, so it cannot raise a Keychain prompt.
    readFile(path)        // -> string
  }
}

class ProviderError extends Error {
  kind: "auth" | "rate_limited" | "network" | "format"
  retryAfterSec?: number
}
```

## Hard rules (all providers)

1. **Never write, log, or persist tokens/credentials anywhere.** Read at call time, use, drop.
2. **Never refresh OAuth tokens.** The owning CLI manages refresh; rotation by us could log
   it out. On expired auth: throw ProviderError("auth") — the caller marks the provider
   stale and retries next poll.
3. Tolerate unknown/missing JSON fields; count and skip malformed lines (surface a
   `parse_errors` counter), never crash the daemon.
4. `utilization` comes only from the provider's own source (API or recorded snapshot).
   Locally summed tokens are for breakdowns/trends only.

## claude.js specifics

- Limits: GET `https://api.anthropic.com/api/oauth/usage`, headers
  `Authorization: Bearer <token>`, `anthropic-beta: oauth-2025-04-20`,
  `User-Agent: claude-code/<version>` (MANDATORY — 429 without it; read version from
  ~/.claude.json or pin a recent one). Token: Keychain service `Claude Code-credentials`,
  **account `$USER`**, JSON `claudeAiOauth.accessToken` (+ `.expiresAt` epoch-ms — if past,
  throw auth, do NOT refresh). Resolve the entry with `resolveOauth()`, never by service
  name alone — other items share that name and carry only `mcpOAuth`. Map buckets five_hour/seven_day/seven_day_opus/seven_day_sonnet →
  windows ({utilization, resets_at ISO}); pass `extra_usage` via meta. Min spacing 180s;
  on 429 exponential backoff honoring Retry-After.
- Events: scan `~/.claude/projects/*/*.jsonl` and `~/.claude/projects/*/<uuid>/subagents/agent-*.jsonl`
  (subagent files: isSubagent=1, sessionId = parent uuid from path). Only lines with
  `"type":"assistant"`. Fields: `message.usage.*`, model from top-level `model` or
  `message.model`, project from the line's `cwd` when present else de-slugged dir name.
  Dedupe key `requestId` (fallback `message.id`); streaming repeats the same requestId with
  growing usage — LAST line wins (INSERT OR REPLACE).
- Statusline fallback file (`data/claude-ratelimits.json`, written by
  scripts/claude-statusline.js): buckets are MERGED, not replaced — each bucket carries its
  own `capturedAt`, and a bucket missing from a new payload (desktop payloads usually carry
  only five_hour) survives with its original capturedAt. The desktop app FABRICATES
  `five_hour.resets_at` = capturedAt + exactly 3600s; `isFabricatedReset()` detects that
  signature (±90s) and the window is emitted with `resetsAt: null` so no fake countdown is
  shown and the freeze detector (status-writer) can flag stuck values. `meta.capturedAt` =
  freshest bucket; `meta.bucketCapturedAt` maps each bucket to its capture time.

## codex.js specifics

- Limits: `rate_limits` is a GLOBAL account value, but each parallel Codex session's rollout
  file holds it only as-of that session's last server round-trip — so we scan ALL
  `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` modified within `scanHorizonHours`
  (config, default 48; fallback: single newest file), take each file's last
  `payload.type:"token_count"` with non-null `payload.rate_limits` (tail-bounded reverse
  scan, per-file cache keyed on mtime+size), and pick the snapshot with the newest embedded
  line `timestamp` (`pickNewestSnapshot`; mtime is only the tie-break). Files without any
  rate_limits (e.g. brand-new sessions) are SKIPPED, never fatal. Windows from
  `primary`/`secondary`: label by window_minutes (240-360 → "5-hour", 10000-10200 → "Weekly",
  43000-44700 → "Monthly", else "<n>-min window"); `resets_at` is EPOCH SECONDS → ISO.
  secondary may be null (single window must render fine); current payloads also carry
  limit_id/limit_name/credits/individual_limit — read-tolerated, ignored.
  meta: plan_type, model (from active turn_context), contextWindow.
  If newest snapshot older than `staleAfterMin` and `networkFallback` on: GET
  `https://chatgpt.com/backend-api/wham/usage` with Bearer `tokens.access_token` +
  `ChatGPT-Account-Id: tokens.account_id` from ~/.codex/auth.json (read-only, same auth rules).
- Events: stream each rollout file in line order tracking current model — update it on
  `turn_context` (`payload.model`) and `thread_settings_applied`
  (`payload.thread_settings.model`). Each `token_count` line: event = delta of
  `payload.info.total_token_usage` vs previous token_count in the SAME file
  (input/cached_input/output/reasoning_output; clamp negatives to 0 — thread rollbacks
  can shrink totals). requestId = `${rolloutFileName}:${lineNo}`. sessionId from
  `session_meta` payload id (fallback: file uuid). project from `session_meta.cwd`
  basename, else "codex". `sub_agent_activity` presence flags subsequent deltas
  isSubagent=1 until the next turn_context.

## gemini.js (Phase 6)

- Limits: POST `https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota`
  (Bearer from `~/.gemini/oauth_creds.json` `access_token`; if `expiry_date` past → auth
  error, no refresh). Buckets → windows: utilization = (1 - remainingFraction) * 100,
  resetsAt = resetTime, key = modelId. May need `v1internal:loadCodeAssist`
  (`metadata.ideType: "GEMINI_CLI"`) first for the project id.
- Events: none in v1 (return empty).

## antigravity.js specifics

- Discovery: run `ps -axww -o pid=,command=` (async `execFile`). Find the line containing
  `language_server_macos` AND `--app_data_dir antigravity-ide`; extract the pid (first
  token) and the value after `--csrf_token`. A second process with
  `--app_data_dir antigravity` (no "-ide" suffix, an old daily build) may also be present —
  only fall back to it when no antigravity-ide process exists. NEVER log, persist, or
  include the csrf token in any error message.
- Ports: `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>`; extract every listening port via a
  `:(\d+) (LISTEN)` regex. The process listens on two ports — one HTTPS-only (a plain HTTP
  POST gets HTTP 400 "Client sent an HTTP request to an HTTPS server."), the other answers.
  Try each candidate port in turn; on non-200 or a non-JSON body, move to the next port.
- RPC: POST `http://127.0.0.1:<port>/exa.language_server_pb.LanguageServerService/GetUserStatus`,
  headers `Connect-Protocol-Version: 1`, `Content-Type: application/json`,
  `X-Codeium-Csrf-Token: <csrf>`, body `{}`, `AbortSignal.timeout(3000)`. Success = HTTP 200
  with a JSON body containing `userStatus`. The working `{pid, port, csrf}` is cached at
  module level; on any subsequent failure the cache is cleared and rediscovery happens once
  before falling back to state.vscdb.
- Response shape: `userStatus.cascadeModelConfigData.clientModelConfigs[]`, each
  `{ label, quotaInfo?: { remainingFraction?, resetTime?, isExhausted? } }`; plan comes from
  `userStatus.userTier.description || .name`. `remainingFraction` is the fraction
  REMAINING — utilization = `(1 - remainingFraction) * 100`, clamped 0-100. This is proto3
  JSON, so zero values are omitted: `quotaInfo` present but `remainingFraction` absent means
  0 remaining (100% utilization); `isExhausted === true` also means 100%. Models with no
  `quotaInfo` at all are skipped.
- Fallback (state_vscdb): used when discovery/RPC fails. Path:
  `~/Library/Application Support/Antigravity IDE/User/globalStorage/state.vscdb`, opened
  with `new DatabaseSync(path, { readOnly: true })`. Query only
  `SELECT value FROM ItemTable WHERE key = 'antigravityUnifiedStateSync.userStatus'`, then
  close the handle promptly. **Security note: this file also stores refresh tokens under
  other keys — read only the userStatus key, never any other key, and never log its
  contents.** The stored value is base64 text wrapping protobuf bytes, sometimes with an
  extra layer of base64-wrapped nesting; `walkProto` is a tolerant field walker (wire types
  0/1/2/5) and `decodeUserStatus` recursively searches wire-2 fields (depth cap ~6) for a
  buffer containing field 33 (wire 2) — the UserStatus proto's model-config container. Its
  repeated field 1 entries are models: field 1 (wire 2) = label, field 15 (wire 2) = quota
  `{ field 1 (wire 5) = float32 LE remainingFraction, field 2 (wire 2) = Timestamp
  { field 1 (wire 0) = epoch seconds } }`; same remaining-fraction semantics as the RPC path.
  Models without field 15 are skipped. `meta.capturedAt` for this source is the vscdb file's
  mtime (fs.stat), not "now" — the collector's expired-window logic depends on that
  distinction.
- Bucketing (`bucketWindows`, shared by both sources): all models sharing an identical
  `resetTime + remainingFraction` signature are grouped into one window (verified live: all
  Gemini models share one quota bucket, Claude + GPT models share a second). Member
  families are classified from the label (`/gemini/i`, `/claude/i`, `/gpt/i`, else
  `'other'`); window key is `gemini_bucket` when every member is gemini,
  `claude_gpt_bucket` when members are a subset of `{claude, gpt}`, else `bucket_<n>` in
  stable order. No `windowMinutes` (the ~5h period is observed, not authoritative) and no
  weekly window — Antigravity's payload doesn't have one.
- Events: no token stream exists — return empty, same as gemini.js.
