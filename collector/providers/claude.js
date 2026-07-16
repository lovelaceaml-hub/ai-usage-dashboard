/**
 * collector/providers/claude.js
 *
 * Data-source provider for Claude Code / claude.ai usage. See collector/providers/INTERFACE.md
 * for the contract and docs/DATA-SOURCES.md for where every field comes from.
 *
 * Never imports another provider or dashboard code. Never logs secrets. Never refreshes
 * OAuth tokens — Claude Code owns that; we go stale and wait.
 */
import { glob, readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderError } from "../lib/provider-error.js";
import { readNewLines } from "../lib/jsonl-cursor.js";

// ---------------------------------------------------------------------------------------
// Parse-error counter (Hard rule #3: tolerate unknown/missing fields, surface a counter,
// never crash). Reset on read, per INTERFACE.md guidance that "reset per call is fine".
// ---------------------------------------------------------------------------------------
let parseErrorCount = 0;

/** @returns {number} malformed-line count observed since the last call; resets it to 0. */
export function getParseErrors() {
  const n = parseErrorCount;
  parseErrorCount = 0;
  return n;
}

const LIMIT_BUCKETS = {
  five_hour: "5-hour",
  seven_day: "Weekly",
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet",
};

const STATUSLINE_BUCKETS = {
  five_hour: "5-hour",
  seven_day: "Weekly",
};

/**
 * GET https://api.anthropic.com/api/oauth/usage — the authoritative source for the
 * account-wide 5-hour/weekly/weekly-per-model limit percentages.
 *
 * Selection order:
 *  1. Try the OAuth usage endpoint (Keychain token). On success, use it (source "oauth_api").
 *  2. If that fails with kind "auth" (expired token / 401 — the daemon can't refresh it,
 *     only Claude Code itself can), fall back to the local statusline snapshot written by
 *     scripts/claude-statusline.js, if one exists (source "statusline_file").
 *  3. If neither is available, rethrow the auth error so the caller marks us stale.
 *
 * @param {object} ctx
 * @returns {Promise<{windows: object[], meta: object, source: string}>}
 */
export async function collectLimits(ctx) {
  try {
    return await collectLimitsViaOAuth(ctx);
  } catch (err) {
    if (err instanceof ProviderError && err.kind === "auth") {
      const fallback = await tryStatuslineFallback(ctx);
      if (fallback) return fallback;
    }
    throw err;
  }
}

async function collectLimitsViaOAuth(ctx) {
  const raw = await ctx.secrets.readKeychain("Claude Code-credentials");
  let creds;
  try {
    creds = JSON.parse(raw);
  } catch (err) {
    throw new ProviderError(
      "format",
      `Claude Code-credentials Keychain entry is not valid JSON: ${err.message}`
    );
  }

  const oauth = creds?.claudeAiOauth;
  const accessToken = oauth?.accessToken;
  const expiresAt = oauth?.expiresAt;

  if (!accessToken) {
    throw new ProviderError("auth", "no Claude Code OAuth access token found in Keychain");
  }
  if (typeof expiresAt === "number" && expiresAt < Date.now()) {
    throw new ProviderError("auth", "token expired; waiting for Claude Code to refresh it");
  }

  const version = await getClaudeCodeVersion();

  let res;
  try {
    res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
        // MANDATORY: without a claude-code UA the request lands in an aggressively
        // rate-limited bucket and 429s persistently (see docs/DATA-SOURCES.md).
        "User-Agent": `claude-code/${version}`,
      },
    });
  } catch (err) {
    throw new ProviderError("network", `failed to reach Claude usage endpoint: ${err.message}`);
  }

  if (res.status === 401 || res.status === 403) {
    throw new ProviderError(
      "auth",
      `Claude usage endpoint returned HTTP ${res.status} (token likely expired)`
    );
  }
  if (res.status === 429) {
    const retryAfterHeader = res.headers?.get?.("retry-after");
    const parsed = Number.parseInt(retryAfterHeader, 10);
    throw new ProviderError("rate_limited", "Claude usage endpoint rate-limited us (429)", {
      retryAfterSec: Number.isFinite(parsed) && parsed > 0 ? parsed : 300,
    });
  }
  if (!res.ok) {
    throw new ProviderError("network", `Claude usage endpoint returned HTTP ${res.status}`);
  }

  let body;
  try {
    body = await res.json();
  } catch (err) {
    throw new ProviderError("format", `Claude usage endpoint returned non-JSON body: ${err.message}`);
  }

  const windows = [];
  const consumedKeys = new Set(["extra_usage"]);

  for (const [key, label] of Object.entries(LIMIT_BUCKETS)) {
    consumedKeys.add(key);
    const bucket = body?.[key];
    if (!bucket || typeof bucket !== "object") continue; // null when that bucket is unused
    if (typeof bucket.utilization !== "number") continue;
    windows.push({
      key,
      label,
      utilization: bucket.utilization,
      resetsAt: bucket.resets_at ?? null,
    });
  }

  // Unknown extra buckets: any top-level object with a numeric `utilization` and a
  // `resets_at` field becomes a window too, so a new bucket the API adds later doesn't
  // just silently disappear.
  for (const [key, value] of Object.entries(body ?? {})) {
    if (consumedKeys.has(key)) continue;
    if (
      value &&
      typeof value === "object" &&
      typeof value.utilization === "number" &&
      "resets_at" in value
    ) {
      windows.push({
        key,
        label: prettifyKey(key),
        utilization: value.utilization,
        resetsAt: value.resets_at ?? null,
      });
    }
  }

  return {
    windows,
    meta: { plan: "max", extraUsage: body?.extra_usage ?? null },
    source: "oauth_api",
  };
}

/**
 * Reads the snapshot scripts/claude-statusline.js writes on every Claude Code statusline
 * render. Used only when the OAuth endpoint is unreachable because the Keychain token is
 * expired (this daemon is never allowed to refresh it itself).
 */
async function tryStatuslineFallback(ctx) {
  const filePath = resolveStatuslineFilePath(ctx);

  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return null; // no snapshot on disk yet - no fallback available
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    ctx.log?.("warn", `claude: statusline snapshot is not valid JSON: ${err.message}`);
    return null;
  }

  const rl = data?.rate_limits;
  if (!rl || typeof rl !== "object") return null;

  const windows = [];
  for (const [key, label] of Object.entries(STATUSLINE_BUCKETS)) {
    const bucket = rl[key];
    if (!bucket || typeof bucket !== "object") continue;
    const utilization =
      typeof bucket.used_percentage === "number"
        ? bucket.used_percentage
        : typeof bucket.utilization === "number"
        ? bucket.utilization
        : null;
    if (utilization == null) continue;

    let resetsAt = null;
    if (typeof bucket.resets_at === "number") {
      resetsAt = new Date(bucket.resets_at * 1000).toISOString();
    } else if (typeof bucket.resets_at === "string") {
      resetsAt = bucket.resets_at;
    }

    windows.push({ key, label, utilization, resetsAt });
  }

  if (windows.length === 0) return null;

  return {
    windows,
    // capturedAt lets the caller decide staleness; we never refuse to return old data here.
    meta: { plan: "max", extraUsage: null, capturedAt: data.capturedAt ?? null },
    source: "statusline_file",
  };
}

function resolveStatuslineFilePath(ctx) {
  if (ctx.config?.claudeStatuslineFile) return ctx.config.claudeStatuslineFile;

  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const configuredDataDir = ctx.config?.dataDir;
  const dataDir = configuredDataDir
    ? path.isAbsolute(configuredDataDir)
      ? configuredDataDir
      : path.join(projectRoot, configuredDataDir)
    : path.join(projectRoot, "data");

  return path.join(dataDir, "claude-ratelimits.json");
}

async function getClaudeCodeVersion() {
  try {
    const raw = await readFile(path.join(os.homedir(), ".claude.json"), "utf8");
    const data = JSON.parse(raw);
    if (typeof data.lastOnboardingVersion === "string" && data.lastOnboardingVersion) {
      return data.lastOnboardingVersion;
    }
  } catch {
    // fall through to the pinned default
  }
  return "2.0.0";
}

function prettifyKey(key) {
  return key
    .split("_")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

// ---------------------------------------------------------------------------------------
// Events: per-model / per-project token detail measured locally from Claude Code's own
// transcript files.
// ---------------------------------------------------------------------------------------

/**
 * Scans ~/.claude/projects/*\/*.jsonl (top-level session transcripts) and
 * ~/.claude/projects/*\/*\/subagents/agent-*.jsonl (subagent transcripts), emitting one
 * UsageEvent per `"type":"assistant"` line that carries `message.usage`.
 *
 * Alongside events, returns `sessionFacts` (see INTERFACE.md): per-session tool-call
 * counts, edited-file paths, and the opening prompt, accumulated from the same lines
 * in the same pass.
 *
 * @param {object} ctx
 * @param {{get(path: string): any, save(path: string, cursor: any): void}} cursorStore
 * @returns {Promise<{events: object[], cursors: Record<string, any>, sessionFacts: object[]}>}
 */
export async function collectEvents(ctx, cursorStore) {
  const claudeDir = ctx.config?.claudeDir ?? path.join(os.homedir(), ".claude");
  const projectsDir = path.join(claudeDir, "projects");
  const homeDir = ctx.config?.homeDir ?? os.homedir();

  const files = await enumerateClaudeFiles(projectsDir);
  const events = [];
  const cursors = {};
  /** @type {Map<string, {sessionId:string, provider:string, toolCalls:number, filesEdited:Set<string>, firstPrompt:(string|null), firstPromptTs:(string|null)}>} */
  const factsBySession = new Map();
  const factsFor = (sessionId) => {
    let f = factsBySession.get(sessionId);
    if (!f) {
      f = { sessionId, provider: "claude", toolCalls: 0, filesEdited: new Set(), firstPrompt: null, firstPromptTs: null };
      factsBySession.set(sessionId, f);
    }
    return f;
  };

  for (const file of files) {
    let stats;
    try {
      stats = await stat(file.path);
    } catch (err) {
      ctx.log?.("warn", `claude: could not stat ${path.basename(file.path)}: ${err.message}`);
      continue;
    }

    // PERF: the jsonl-cursor module's own cursor already carries {mtime, bytesRead}; skip
    // the read entirely when neither has moved since last time (nothing new to ingest).
    const prevCursor = cursorStore.get(file.path) ?? null;
    if (
      prevCursor &&
      typeof prevCursor.bytesRead === "number" &&
      prevCursor.mtime === stats.mtime.toISOString() &&
      prevCursor.bytesRead === stats.size
    ) {
      continue;
    }

    let result;
    try {
      result = await readNewLines(file.path, prevCursor);
    } catch (err) {
      ctx.log?.("warn", `claude: failed reading ${path.basename(file.path)}: ${err.message}`);
      continue;
    }

    for (const { lineNo, text } of result.lines ?? []) {
      if (!text || !text.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        parseErrorCount++;
        continue;
      }

      const sessionId = file.isSubagent
        ? file.parentSessionId
        : obj.sessionId || path.basename(file.path, ".jsonl");
      const project = deriveProject(obj.cwd, file.projectDirName, homeDir);

      const event = parseAssistantLine(obj, {
        isSubagent: file.isSubagent ? 1 : 0,
        sessionId,
        project,
        lineNo,
      });
      if (event) events.push(event);

      const lineFacts = extractLineFacts(obj);
      if (lineFacts) {
        const facts = factsFor(sessionId);
        if (lineFacts.kind === "assistant") {
          facts.toolCalls += lineFacts.toolCalls;
          for (const f of lineFacts.filesEdited) facts.filesEdited.add(f);
        } else if (lineFacts.kind === "user" && !file.isSubagent && facts.firstPrompt == null) {
          // Subagent files' user line is the delegated task, not Anthony's prompt.
          facts.firstPrompt = lineFacts.promptText;
          facts.firstPromptTs = lineFacts.ts;
        }
      }
    }

    cursorStore.save(file.path, result.cursor ?? null);
    cursors[file.path] = result.cursor ?? null;
  }

  const sessionFacts = [...factsBySession.values()].map((f) => ({
    sessionId: f.sessionId,
    provider: f.provider,
    toolCalls: f.toolCalls,
    filesEdited: [...f.filesEdited],
    firstPrompt: f.firstPrompt,
    firstPromptTs: f.firstPromptTs,
  }));

  return { events, cursors, sessionFacts };
}

/**
 * Pure, side-effect-free line parser (exported for tests). Converts one already-parsed
 * JSONL object into a UsageEvent, or null if the line isn't a usable assistant-usage line.
 *
 * @param {object} obj - parsed JSON of one transcript line
 * @param {{isSubagent?: 0|1, sessionId?: string, project?: string, lineNo?: number}} [opts]
 * @returns {object|null}
 */
export function parseAssistantLine(obj, { isSubagent = 0, sessionId, project, lineNo } = {}) {
  if (!obj || typeof obj !== "object" || obj.type !== "assistant") return null;

  const message = obj.message;
  const usage = message?.usage;
  if (!usage || typeof usage !== "object") {
    parseErrorCount++;
    return null;
  }

  const ts = typeof obj.timestamp === "string" ? obj.timestamp : null;
  if (!ts) {
    parseErrorCount++;
    return null;
  }

  // Dedupe key: line-level requestId, then message.id, then a synthetic fallback. The
  // spec's documented fallback is `${sessionId}:${lineNo}`; when this pure helper is
  // called directly (tests) without a lineNo, we fall back further to the line's own
  // uuid so the key is still unique.
  const requestId =
    obj.requestId || message?.id || `${sessionId ?? "unknown"}:${lineNo ?? obj.uuid ?? Date.now()}`;

  // Claude Code emits placeholder "<synthetic>" assistant lines that carry no real usage;
  // they would only add noise rows to per-model breakdowns.
  const modelId = obj.model || message?.model || "unknown";
  if (modelId === "<synthetic>") return null;

  return {
    provider: "claude",
    sessionId: sessionId ?? obj.sessionId ?? "unknown",
    project: project ?? "unknown",
    model: modelId,
    ts,
    requestId,
    input: num(usage.input_tokens),
    output: num(usage.output_tokens),
    cacheCreation: num(usage.cache_creation_input_tokens),
    cacheRead: num(usage.cache_read_input_tokens),
    cacheCreation1h: num(usage.cache_creation?.ephemeral_1h_input_tokens),
    cacheCreation5m: num(usage.cache_creation?.ephemeral_5m_input_tokens),
    webSearch: num(usage.server_tool_use?.web_search_requests),
    webFetch: num(usage.server_tool_use?.web_fetch_requests),
    reasoningOutput: 0, // Codex-only field
    isSubagent: isSubagent ? 1 : 0,
  };
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// ---------------------------------------------------------------------------------------
// Session facts: per-line signals for the advisor's feature extraction (tool calls,
// files edited, first prompt). Same transcript lines the event parser reads — extracted
// in the same single pass so the byte cursors keep deltas exactly-once.
// ---------------------------------------------------------------------------------------

/** Tool names whose invocation edits a file; `input.file_path`/`notebook_path` is the file. */
const FILE_EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * Pure, side-effect-free facts extractor (exported for tests). Given one parsed
 * transcript line, returns the advisor-relevant signal it carries, or null:
 *  - assistant lines -> {kind:"assistant", toolCalls, filesEdited[]} counting the
 *    message's tool_use blocks and any file-editing tool inputs among them.
 *  - user lines -> {kind:"user", promptText, ts} ONLY for a session's opening prompt
 *    (parentUuid === null): mid-conversation user lines, tool results, sidechain/meta
 *    lines, and command/system wrappers (text starting with "<" or "[") return null.
 *    The parentUuid guard matters because incremental ingest can start mid-file — a
 *    batch's first user line is not necessarily the session's first prompt.
 * @param {object} obj - parsed JSON of one transcript line
 * @returns {{kind:"assistant", toolCalls:number, filesEdited:string[]}
 *          |{kind:"user", promptText:string, ts:(string|null)}|null}
 */
export function extractLineFacts(obj) {
  if (!obj || typeof obj !== "object") return null;

  if (obj.type === "assistant") {
    const content = obj.message?.content;
    if (!Array.isArray(content)) return null;
    let toolCalls = 0;
    const filesEdited = [];
    for (const block of content) {
      if (!block || block.type !== "tool_use") continue;
      toolCalls++;
      if (FILE_EDIT_TOOLS.has(block.name)) {
        const file = block.input?.file_path || block.input?.notebook_path;
        if (typeof file === "string" && file) filesEdited.push(file);
      }
    }
    if (toolCalls === 0) return null;
    return { kind: "assistant", toolCalls, filesEdited };
  }

  if (obj.type === "user") {
    if (obj.parentUuid !== null) return null; // only the session-opening prompt
    if (obj.isSidechain === true || obj.isMeta === true) return null;
    const content = obj.message?.content;
    let text = null;
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      const parts = content
        .filter((b) => b && b.type === "text" && typeof b.text === "string")
        .map((b) => b.text);
      if (parts.length) text = parts.join("\n");
    }
    if (!text) return null;
    const trimmed = text.trim();
    // "<command-name>..." / "<local-command-stdout>" wrappers and "[Request interrupted...]"
    // style markers are plumbing, not what Anthony actually asked for.
    if (!trimmed || trimmed.startsWith("<") || trimmed.startsWith("[")) return null;
    return {
      kind: "user",
      promptText: trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed,
      ts: typeof obj.timestamp === "string" ? obj.timestamp : null,
    };
  }

  return null;
}

/**
 * Walks ~/.claude/projects looking for top-level session transcripts and
 * <project>/<session-uuid>/subagents/agent-*.jsonl files. Tries fs.promises.glob first
 * (available and warning-free on Node 24.18.0, verified during development); falls back
 * to a manual readdir walk if glob throws (e.g. an older Node without it).
 */
async function enumerateClaudeFiles(projectsDir) {
  const topPattern = path.join(projectsDir, "*", "*.jsonl");
  const subPattern = path.join(projectsDir, "*", "*", "subagents", "agent-*.jsonl");

  const topFiles = await globSafe(topPattern);
  const subFiles = await globSafe(subPattern);

  if (topFiles !== null && subFiles !== null) {
    const files = [];
    for (const p of topFiles) {
      files.push({
        path: p,
        isSubagent: false,
        parentSessionId: null,
        projectDirName: path.basename(path.dirname(p)),
      });
    }
    for (const p of subFiles) {
      // .../<projectDirName>/<sessionUuid>/subagents/agent-*.jsonl
      const subagentsDir = path.dirname(p);
      const sessionDir = path.dirname(subagentsDir);
      const projectDir = path.dirname(sessionDir);
      files.push({
        path: p,
        isSubagent: true,
        parentSessionId: path.basename(sessionDir),
        projectDirName: path.basename(projectDir),
      });
    }
    return files;
  }

  return manualWalkClaudeFiles(projectsDir);
}

async function globSafe(pattern) {
  try {
    const out = [];
    for await (const f of glob(pattern)) out.push(f);
    return out;
  } catch {
    return null; // signal caller to use the manual-walk fallback
  }
}

async function manualWalkClaudeFiles(projectsDir) {
  const files = [];
  let projectDirs;
  try {
    projectDirs = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return files; // ~/.claude/projects doesn't exist yet - nothing to scan
  }

  for (const projectEntry of projectDirs) {
    if (!projectEntry.isDirectory()) continue;
    const projectDirName = projectEntry.name;
    const projectPath = path.join(projectsDir, projectDirName);

    let entries;
    try {
      entries = await readdir(projectPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push({
          path: path.join(projectPath, entry.name),
          isSubagent: false,
          parentSessionId: null,
          projectDirName,
        });
        continue;
      }
      if (!entry.isDirectory()) continue;

      const sessionUuid = entry.name;
      const subagentsDir = path.join(projectPath, sessionUuid, "subagents");
      let subEntries;
      try {
        subEntries = await readdir(subagentsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const subEntry of subEntries) {
        if (subEntry.isFile() && /^agent-.*\.jsonl$/.test(subEntry.name)) {
          files.push({
            path: path.join(subagentsDir, subEntry.name),
            isSubagent: true,
            parentSessionId: sessionUuid,
            projectDirName,
          });
        }
      }
    }
  }

  return files;
}

function deriveProject(cwd, projectDirName, homeDir) {
  if (typeof cwd === "string" && cwd.trim()) {
    return path.basename(cwd);
  }
  return deslugProjectDir(projectDirName, homeDir);
}

/**
 * Claude Code slugs a session's cwd into its project directory name by replacing every
 * "/" with "-" (e.g. "/Users/anthony/Projects/ai-usage-dashboard" ->
 * "-Users-anthony-Projects-ai-usage-dashboard"). That's lossy: hyphens inside real path
 * segments are indistinguishable from slug separators, so a full reverse isn't possible.
 * Best effort, used only when a line has no `cwd` of its own:
 *   1. Strip the home-directory prefix ("-Users-anthony").
 *   2. If what's left starts with "Projects-" (Anthony's project root), the remainder is
 *      almost certainly the actual project folder name — keep its internal hyphens intact
 *      rather than mangling them into slashes.
 *   3. Otherwise, return what's left as-is (still may contain stray separator hyphens).
 */
function deslugProjectDir(dirName, homeDir) {
  if (!dirName) return "unknown";
  const homeParts = String(homeDir || "").split("/").filter(Boolean);
  const homeSlug = homeParts.length ? `-${homeParts.join("-")}` : null;

  let rest = homeSlug && dirName.startsWith(homeSlug) ? dirName.slice(homeSlug.length) : dirName;
  rest = rest.replace(/^-+/, "");
  if (!rest) return dirName;

  const projectsPrefix = "Projects-";
  if (rest.startsWith(projectsPrefix)) {
    return rest.slice(projectsPrefix.length);
  }
  return rest;
}
