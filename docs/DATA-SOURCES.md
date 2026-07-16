# Data sources (the exact contracts this app depends on)

This file records where every number on the dashboard comes from, so a future session can
re-verify or repair quickly if a source changes. Last verified: 2026-07-15 on this Mac.

## Claude — official limit percentages (authoritative)

- `GET https://api.anthropic.com/api/oauth/usage`
- Headers (all three required):
  - `Authorization: Bearer <accessToken>`
  - `anthropic-beta: oauth-2025-04-20`
  - `User-Agent: claude-code/<version>` — without a claude-code UA the request lands in an
    aggressively rate-limited bucket and 429s persistently.
- Response: `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet` (each
  `{utilization: 0-100, resets_at: ISO8601}`, per-model buckets null when unused) and
  `extra_usage {is_enabled, monthly_limit, used_credits, utilization}`.
- These numbers cover the whole shared pool: claude.ai web, mobile, desktop, and Claude Code.
- Token: macOS Keychain, service `Claude Code-credentials`
  (`security find-generic-password -s "Claude Code-credentials" -w`), JSON field
  `claudeAiOauth.accessToken`; `claudeAiOauth.expiresAt` is epoch-ms (~1 hour life).
  **We never refresh it** — Claude Code owns the refresh token; we go stale and wait.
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

## Claude — per-model / per-project token detail (measured locally)

- Files: `~/.claude/projects/<project-slug>/<session-uuid>.jsonl` and
  `~/.claude/projects/<project-slug>/<session-uuid>/subagents/agent-*.jsonl`.
- Lines with `"type":"assistant"` carry: `model`, `timestamp` (ISO UTC), `requestId`, and
  `message.usage`: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`,
  `cache_read_input_tokens`, `cache_creation.{ephemeral_1h_input_tokens,ephemeral_5m_input_tokens}`,
  `server_tool_use.{web_search_requests,web_fetch_requests}`. Extra fields exist
  (`service_tier`, `iterations`, `speed`, `inference_geo`) — ignored.
- Streaming writes the same `requestId` repeatedly with growing usage — last line wins.
- Project slug = cwd with `/` replaced by `-`; prefer the line's `cwd` field when present.

## Codex — limit percentage + reset (authoritative, offline)

- Files: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`.
- Last `{"type":"event_msg","payload":{"type":"token_count", ...}}` with non-null
  `payload.rate_limits`:
  - `rate_limits.primary/secondary`: `{used_percent, window_minutes, resets_at}` —
    `resets_at` is **epoch seconds**; `window_minutes` ≈300 → 5-hour, 10079/10080 → weekly;
    `secondary` may be null (verified null on this Mac 2026-07-15, primary = weekly).
  - `rate_limits.plan_type` (e.g. "plus"), `rate_limit_reached_type`.
  - `payload.info`: `total_token_usage` / `last_token_usage`
    (`input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens`),
    `model_context_window`.
- Optional freshness fallback (config `providers.codex.networkFallback`):
  `GET https://chatgpt.com/backend-api/wham/usage` with
  `Authorization: Bearer <tokens.access_token>` + `ChatGPT-Account-Id: <tokens.account_id>`
  from `~/.codex/auth.json` (the Codex CLI itself polls this endpoint).

## Codex — per-model attribution (measured locally)

- Same rollout files. The active model is recorded per turn:
  - `{"type":"turn_context","payload":{"model":"gpt-5.6-sol", ...}}`
  - `{"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{"model":...}}}`
    fires on mid-session model switches.
- Attribute each `token_count` delta (vs the previous `token_count` in the same file) to the
  current model. `session_meta.payload` carries the session `cwd` for per-project attribution.
- `sub_agent_activity` events mark subagent work.

## Gemini (stretch, not yet enabled)

- `POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` with Bearer from
  `~/.gemini/oauth_creds.json`; buckets `{remainingFraction, resetTime, modelId}`.
  May require `v1internal:loadCodeAssist` (`metadata.ideType: "GEMINI_CLI"`) first.
- Antigravity: no stable source; experimental local language-server probe only
  (reference: github.com/n2ns/antigravity-panel).

## Reference implementations consulted

steipete/CodexBar, robinebers/openusage, tddworks/ClaudeBar, ryoppippi/ccusage (+@ccusage/codex).
