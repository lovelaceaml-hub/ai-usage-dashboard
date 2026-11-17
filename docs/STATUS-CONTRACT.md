# The status.json contract

## Plain-English summary

Once every collector cycle, `collector/lib/status-writer.js` (functions
`buildStatus` and `buildMenubar`) writes one file: `data/status.json`. That
file is the *only* thing two very different programs read to know "how much
usage is left":

- **The Swift menu bar app** (`menubar/Sources/AIUsageMenuBar/StatusModel.swift`)
  decodes it with Swift's `Codable` to draw the menu-bar text and tooltip.
- **The web dashboard** (plain JS in `dashboard/`) fetches it (via
  `/api/status`) and uses the same fields to draw the gauges, chips, and
  banners for every tab.

Both consumers are **tolerant readers**: unknown fields are ignored, and
missing fields fall back to sensible defaults. That tolerance is what lets
the collector add new fields without instantly breaking the Swift app — but
it also means nothing stops a rename or field removal from silently going
unnoticed until someone wonders why the menu bar looks wrong. That's why this
contract is written down, and why `tests/status-contract.test.js` asserts it
in code.

**The rule:** any change to this file's shape must be either (a) purely
additive (a new optional field nothing depends on yet), or (b) update *all
three* of: this document, the Swift decode side (`StatusModel.swift`), the
dashboard JS that reads the field, and `tests/status-contract.test.js`.

## Top-level shape

| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | number | Currently always `1`. |
| `generatedAt` | string (ISO 8601, UTC) | When this snapshot was written. The Swift app treats anything older than 10 minutes as stale. |
| `dashboardUrl` | string | `http://127.0.0.1:<port>` — lets the menu bar open the dashboard. |
| `providers` | object, keyed by provider name (`claude`, `codex`, `antigravity`, `gemini`) | See "Per-provider fields" below. |
| `alerts` | array | Threshold-crossing events; currently informational only, not covered by the contract test. |
| `menubar` | object | See "Menubar block" below. |

## Per-provider fields (`providers.<name>`)

| Field | Type | Notes |
|---|---|---|
| `ok` | boolean | Did the last check succeed. |
| `stale` | boolean | True if the collector hasn't gotten a fresh read recently. |
| `lastSuccessAt` | string\|null (ISO 8601) | Last time this provider's check succeeded. |
| `plan` | string\|null | e.g. `"max"`, `"plus"`, `"pro"`. |
| `model` | string\|null | Current/last-seen model identifier, if known. |
| `contextWindow` | number\|null | Always present; `null` when the provider does not report it. |
| `snapshotAt` | string\|null (ISO 8601) | Only meaningful on Antigravity's cached `state_vscdb` source: when the cached numbers were actually captured, which can be well before `lastSuccessAt` (the read time). `null` elsewhere. |
| `error` | string\|null | Last error message, if `ok` is false. |
| `authFailed` | boolean | True when the provider says its sign-in is gone (today only Claude can report this). Drives the sign-in alert. |
| `parseErrors` | number | Count of parse failures seen for this provider. |
| `source` | string\|null | Which upstream path produced this state (e.g. Claude's `statusline_file` fallback). Drives freeze detection and the `hint` field — see status-writer.js's `CLAUDE_STATUSLINE_SOURCE`. |
| `hint` | string\|null | Plain-English action the user must take by hand (e.g. "run `claude` in Terminal"). Only Claude on the statusline-fallback source ever sets this today. |
| `windows` | array of window objects | See "Per-window fields" below. |
| `extraUsage` | object\|null | Provider-specific extra usage info, passthrough. |
| `credits` | object\|null | Antigravity-only monthly credit pools (`prompt`/`flow`, each `{available, monthly}`). |
| `today` | object | `{input, output, cacheRead, cacheCreation, byModel}` — local token totals for today, summed from the collector's own event database. Not an official quota number. |
| `weeklyModels` | array of `{model, tokens}` | Each model's token usage (`input+output`, cache excluded) over the past week, aligned to the provider's weekly reset (falls back to a rolling 7 days if no weekly reset is known). Codex always lists the ten catalog rows independently — `GPT-6 Luna`, `GPT-6.1 Sol`, `GPT-6 Astra`, `GPT-5.6 Sol`, `GPT-5.6 Terra`, `GPT-5.6 Luna`, `GPT-5.5`, `GPT-5.4 Mini`, `GPT-5.3 Codex Spark`, and `Internal auto review` — including zero-use rows. Unknown raw ids remain independent rows; no known model is folded into `Other`. Claude lists whichever models have rows, using the same friendly-name formatting as the dashboard (`formatModelName`). Antigravity is the exception: it publishes no token counts, so its entries carry `weeklyPercent` (its sampled share of the weekly limits, one decimal) instead of `tokens`, plus a `Not attributed` row for movement that could not be credited to a model. `[]` when the provider has no per-model data yet or when the collector db isn't available. |
| `latestTurn` | object\|null | Most recent locally measured turn for the provider: `{model, effort, speedMode, outputTokensPerSec, timeToFirstTokenMs, durationMs, outputTokens, completedAt}`. Numeric fields are null when the provider did not expose enough timing data. |

## Per-window fields (`providers.<name>.windows[]`)

Each entry describes one rate-limit window (e.g. "5-hour", "weekly") or, for
Antigravity, one pooled bucket shared by several models.

| Field | Type | Notes |
|---|---|---|
| `key` | string | Stable identifier for the window (e.g. `five_hour`, `seven_day_fable`, `gemini_bucket`). Used to correlate a window across snapshots (freeze detection) and, for Antigravity, to pick which bucket's number the menu bar shows. Claude accepts only the known account-wide and friendly model-scoped keys; an undocumented upstream object never becomes a window automatically. |
| `label` | string | Human label, e.g. `"5-hour"`. |
| `utilization` | number | Percentage 0–100. |
| `resetsAt` | string\|null (ISO 8601) | When this window's quota period ends. |
| `resetsFriendly` | string\|null | Precomputed human phrasing of `resetsAt`, e.g. `"today 9:29 PM"` or `"Sat 1:00 AM"`. Added so the Swift app doesn't need its own date-math; both consumers should prefer this field when present and fall back to their own formatter only for older snapshots that predate it (additive field). |
| `resetsCountdown` | string\|null | Precomputed countdown phrasing, e.g. `"in 2h 15m"`. Same fallback rule as `resetsFriendly`. Null when `resetsAt` is missing, invalid, or already in the past — never fabricated. |
| `expired` | boolean | True when `resetsAt` has already passed — the percentage describes a finished period and must not be shown as current. |
| `suspect` | boolean (optional; present only when true) | The collector's own verdict that this window's number looks frozen (unchanged for hours while local usage kept accumulating) — see `detectSuspectWindows`. Only ever computed for the Claude statusline-fallback source. When present and true, no consumer may present the number as current, same as `expired`. |
| `windowMinutes` | number (optional) | Present only when the provider reports a window length. Labels must follow this value: 300 minutes is 5-hour, 10080 is weekly, and an omitted/unknown duration gets a neutral “limit” label rather than an invented cadence. |
| `limitReached` | boolean (optional; present only when true) | The provider's own flag that this pool is refusing calls right now, even if its percentage reads lower. |
| `models` | string[] (optional) | Present only for pooled windows shared by more than one model (Antigravity's buckets) — names which models draw from this window. Omitted entirely for providers that don't send it (Claude, Codex). |

Antigravity exposes four source-backed family pools: a 5-hour and a weekly window for
Gemini models (`gemini_bucket`, `gemini_weekly_bucket`) and the same pair for the Claude
and GPT models it hosts (`claude_gpt_bucket`, `claude_gpt_weekly_bucket`). All four come
from `RetrieveUserQuotaSummary`, the RPC behind the IDE's own limits panel (corrected
2026-09-03; the weekly pair was previously listed as invalid because the older
`GetUserStatus` source carries the 5-hour buckets alone). When only the older source is
available, such as the cached `state_vscdb` snapshot, the two 5-hour windows appear and
the weekly pair is absent rather than reported as zero.

## Menubar block (`menubar`)

| Field | Type | Notes |
|---|---|---|
| `text` | string | The literal menu-bar title, one segment per enabled provider joined by `" · "`. Each segment is either `"<label> <pct>%"`, or with a countdown appended: `"<label> <pct>% ↻<countdown>"` (e.g. `"C 63% ↻2h15m"`), or `"<label> –%"` for a stale/no-data provider. The countdown uses the compact form (`2h15m`, or `3d` once past 24h), computed from the *soonest* live reset across that provider's windows — not necessarily the window whose percentage is shown. |
| `tooltip` | string | One clause per provider, semicolon-joined, e.g. `"Claude 5-hour 63% (resets today 9:29 PM · in 2h 15m)"`. Expired/suspect/stale providers get an explanatory clause instead (e.g. "(official number looks stuck; run claude in Terminal to refresh)"). |
| `attention` | boolean | True if any provider's max live-window utilization has crossed the lowest configured alert threshold (default 80). Computed from the true max across *all* live windows, even when the displayed number (Antigravity's Gemini-bucket override) is different. |

## Copilot and model catalog additions (November 16, 2026)

Existing fields and schema version 1 remain unchanged. Optional provider fields:

| Field | Shape | Meaning |
|---|---|---|
| `creditUsage` | object or null | Personal Copilot credits: `used`, `allowance`, `remaining`, `period` (UTC YYYY-MM), `resetsAt`, `allowanceVerifiedAt`. Unknown allowance and remaining are null. |
| `availableModels` | string array or null | Current catalog labels. Availability is separate from delegation policy and quota capacity. |

Credit values are current only when the provider is successful and fresh, the period matches the current UTC month and its reset is still future. An old snapshot does not carry its balance into a new month. `limitReached` means the source refuses that window even when its utilization is below 100. Native and overview views hide current headroom for refused, invalid, expired, suspect or stale readings. Historical records remain stored.

## Additive-only rule

Because both consumers use tolerant/optional decoding, it is easy to add a
field without anything breaking — that's by design, and how `resetsFriendly`,
`resetsCountdown`, and window `key` were added without a coordinated release.
It is just as easy to silently break a consumer by **renaming or removing** a
field, since nothing loudly fails — the menu bar just quietly stops showing
a countdown, or a dashboard cell goes blank.

So: additive changes (new optional field) need no coordination beyond adding
a row to this table. Any rename, type change, or removal of a field that
either consumer reads must update, in the same change:

1. This document.
2. `menubar/Sources/AIUsageMenuBar/StatusModel.swift` (the Swift `Codable`
   structs and any read sites using the old name).
3. The dashboard JS reading the field (`dashboard/lib.js`,
   `dashboard/tabs/*.js`).
4. `tests/status-contract.test.js`, so a future accidental rename fails
   `npm test` instead of shipping silently.
