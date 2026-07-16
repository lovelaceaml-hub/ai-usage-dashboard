# Provider contract

Every provider is ONE file in this directory exporting two async functions. `main.js`
schedules them; `lib/db.js` persists results. Adding a provider = adding one file and a
config flag. No provider may import another provider or any dashboard code.

```js
export async function collectLimits(ctx)
// -> { windows: [LimitWindow], meta: { plan, model?, contextWindow?, extraUsage? }, source: string }
// source: "oauth_api" | "session_jsonl" | "wham_api" | "quota_api"
// throws ProviderError

export async function collectEvents(ctx, cursors)
// -> { events: [UsageEvent], cursors, sessionMeta? }   // caller persists cursors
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

The caller (`db.applyEnrichment`) maintains `sessions.files_edited` and
`sessions.subagent_count` as DISTINCT counts via the `session_files` / `session_subagents`
side tables (INSERT OR IGNORE), ADDS `toolCalls` to `sessions.tool_calls`, and writes
`first_prompt` once (earliest wins). Because `toolCalls` is additive, each transcript line
must be read exactly once — the byte-offset cursor guarantees that. A one-time re-enrichment
pass (`collector/advisor/enrich.js`, guarded by meta key `enrich_reenrich_v1`) zeroes those
columns and re-scans still-existing transcripts to back-fill sessions ingested before
enrichment existed. Claude implements `sessionMeta`; Codex omits it (its sessions keep
default features and classify at low confidence).

## Shapes

```js
LimitWindow = {
  key: string,            // "five_hour" | "seven_day" | "seven_day_opus" | "primary" | ...
  label: string,          // "5-hour" | "Weekly" | "Weekly Opus" ... (user-facing)
  utilization: number,    // 0-100 float. AUTHORITATIVE - never computed from local tokens
  resetsAt: string|null,  // ISO 8601 UTC
  windowMinutes: number?  // when the source provides it
}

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
    readKeychain(service),// -> Promise<string> (spawns `security find-generic-password -s <service> -w`; async so a slow Keychain can't block the event loop)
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
  JSON `claudeAiOauth.accessToken` (+ `.expiresAt` epoch-ms — if past, throw auth, do NOT
  refresh). Map buckets five_hour/seven_day/seven_day_opus/seven_day_sonnet →
  windows ({utilization, resets_at ISO}); pass `extra_usage` via meta. Min spacing 180s;
  on 429 exponential backoff honoring Retry-After.
- Events: scan `~/.claude/projects/*/*.jsonl` and `~/.claude/projects/*/<uuid>/subagents/agent-*.jsonl`
  (subagent files: isSubagent=1, sessionId = parent uuid from path). Only lines with
  `"type":"assistant"`. Fields: `message.usage.*`, model from top-level `model` or
  `message.model`, project from the line's `cwd` when present else de-slugged dir name.
  Dedupe key `requestId` (fallback `message.id`); streaming repeats the same requestId with
  growing usage — LAST line wins (INSERT OR REPLACE).

## codex.js specifics

- Limits: newest `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` by mtime; scan backwards for
  the last `payload.type:"token_count"` with non-null `payload.rate_limits`. Windows from
  `primary`/`secondary`: label by window_minutes (240-360 → "5-hour", 10000-10200 → "Weekly",
  else "<n>-min window"); `resets_at` is EPOCH SECONDS → ISO. secondary may be null (single
  window must render fine). meta: plan_type, model (from active turn_context), contextWindow.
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
