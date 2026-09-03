/**
 * collector/providers/codex.js
 *
 * Data-source provider for the Codex CLI / ChatGPT usage. See collector/providers/INTERFACE.md
 * for the contract and docs/DATA-SOURCES.md for where every field comes from.
 *
 * Never imports another provider or dashboard code. Never logs secrets. Never refreshes
 * OAuth tokens.
 */
import { glob, open, readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ProviderError } from "../lib/provider-error.js";
import { readNewLines, makeLoopYielder } from "../lib/jsonl-cursor.js";

const FIVE_HOUR_MIN = [240, 360];
const WEEKLY_MIN = [10000, 10200];
const MONTHLY_MIN = [43000, 44700];
const TAIL_READ_BYTES = 512 * 1024; // 512 KB
const LARGE_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Turns one `rate_limits.primary` / `rate_limits.secondary` object into a LimitWindow.
 * Exported (pure) for tests.
 *
 * @param {string} key - "primary" | "secondary" | any wham-derived key
 * @param {{used_percent?: number, window_minutes?: number, resets_at?: number}|null|undefined} rl
 * @returns {object|null}
 */
export function windowFromRateLimit(key, rl) {
  if (!rl || typeof rl !== "object") return null;
  const minutes = typeof rl.window_minutes === "number" ? rl.window_minutes : undefined;
  const utilization =
    typeof rl.used_percent === "number"
      ? rl.used_percent
      : typeof rl.used_percentage === "number"
      ? rl.used_percentage
      : typeof rl.utilization === "number"
      ? rl.utilization
      : 0;
  const resetsAt = typeof rl.resets_at === "number" ? new Date(rl.resets_at * 1000).toISOString() : typeof rl.resets_at === "string" ? rl.resets_at : null;

  return {
    key,
    label: labelForWindow(key, minutes, rl),
    utilization,
    resetsAt,
    ...(minutes !== undefined ? { windowMinutes: minutes } : {}),
  };
}

function labelForWindow(key, minutes, rl) {
  const isSpark =
    key === "spark" ||
    key === "codex_spark" ||
    key === "gpt_5_3_codex_spark" ||
    key === "weekly_spark" ||
    key === "spark_weekly";
  if (isSpark) {
    if (typeof minutes !== "number") return "GPT-5.3 Codex Spark limit";
    if (minutes >= FIVE_HOUR_MIN[0] && minutes <= FIVE_HOUR_MIN[1]) {
      return "5-hour GPT-5.3 Codex Spark";
    }
    if (minutes >= WEEKLY_MIN[0] && minutes <= WEEKLY_MIN[1]) {
      return "Weekly GPT-5.3 Codex Spark";
    }
    if (minutes >= MONTHLY_MIN[0] && minutes <= MONTHLY_MIN[1]) {
      return "Monthly GPT-5.3 Codex Spark";
    }
    return `${Math.round(minutes / 60)}-hour GPT-5.3 Codex Spark`;
  }
  if (typeof minutes !== "number") {
    if (key === "primary") return "Weekly";
    if (key === "secondary") return "5-hour";
    return prettifyKey(key);
  }
  if (minutes >= FIVE_HOUR_MIN[0] && minutes <= FIVE_HOUR_MIN[1]) return "5-hour";
  if (minutes >= WEEKLY_MIN[0] && minutes <= WEEKLY_MIN[1]) return "Weekly";
  if (minutes >= MONTHLY_MIN[0] && minutes <= MONTHLY_MIN[1]) return "Monthly";
  return `${Math.round(minutes / 60)}-hour window`;
}

function prettifyKey(key) {
  return key
    .split("_")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Reads the newest ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl file and scans it
 * (tail-first for large files) for the last recorded rate_limits snapshot. Optionally
 * refreshes via the wham/usage endpoint when that snapshot looks stale.
 *
 * @param {object} ctx
 * @returns {Promise<{windows: object[], meta: object, source: string}>}
 */
export async function collectLimits(ctx) {
  const codexDir = ctx.config?.codexDir ?? path.join(os.homedir(), ".codex");
  const sessionsDir = path.join(codexDir, "sessions");

  const horizonHours = ctx.config?.providers?.codex?.scanHorizonHours ?? 48;
  const horizonMs = horizonHours * 60 * 60 * 1000;

  const candidateFiles = await recentRolloutFiles(sessionsDir, horizonMs);
  if (candidateFiles.length === 0) {
    throw new ProviderError("format", "no Codex rollout files found under ~/.codex/sessions");
  }

  const candidates = [];
  const maybeYield = makeLoopYielder(10);
  for (const f of candidateFiles) {
    await maybeYield();
    const snapshot = await readLastRateLimitSnapshotCached(f.path, { mtimeMs: f.mtimeMs, size: f.size });
    if (!snapshot) continue;
    candidates.push({ snapshot, mtimeMs: f.mtimeMs });
  }

  const picked = pickNewestSnapshot(candidates);
  if (!picked) {
    throw new ProviderError(
      "format",
      `no rate_limits snapshot found in any rollout file modified in the last ${horizonHours}h`
    );
  }
  const snapshot = picked.snapshot;

  let windows = buildWindowsFromSnapshot(snapshot.rateLimits, snapshot.model);
  let meta = {
    plan: snapshot.rateLimits?.plan_type ?? null,
    model: snapshot.model ?? null,
    contextWindow: snapshot.contextWindow ?? null,
  };
  let source = "session_jsonl";

  const staleAfterMin = ctx.config?.providers?.codex?.staleAfterMin;
  const networkFallback = ctx.config?.providers?.codex?.networkFallback ?? true;
  const snapshotTs = snapshot.ts ? Date.parse(snapshot.ts) : NaN;
  const isStale =
    typeof staleAfterMin === "number" &&
    Number.isFinite(snapshotTs) &&
    Date.now() - snapshotTs > staleAfterMin * 60_000;

  if (networkFallback || isStale) {
    try {
      const fresh = await fetchWhamUsage(codexDir);
      if (fresh) {
        windows = fresh.windows;
        meta = { ...meta, ...fresh.meta };
        source = "wham_api";
      }
    } catch (err) {
      ctx.log?.("warn", `codex: wham/usage fallback failed, using local snapshot: ${err.message}`);
    }
  }

  return { windows, meta, source };
}

function buildWindowsFromSnapshot(rateLimits, model) {
  if (!rateLimits || typeof rateLimits !== "object") return [];
  const windows = [];
  const consumedKeys = new Set(["plan_type"]);

  const isSparkTurn = typeof model === "string" && model.toLowerCase().includes("spark");

  // A Spark snapshot names itself in limit_name ("GPT-5.3-Codex-Spark"), which is
  // more reliable than sniffing the turn's model string.
  const limitName = typeof rateLimits.limit_name === "string" ? rateLimits.limit_name.toLowerCase() : "";
  const isSparkSnapshot = limitName.includes("spark") || isSparkTurn;

  const knownKeys = ["primary", "secondary", "spark", "codex_spark", "gpt_5_3_codex_spark", "weekly_spark", "spark_weekly"];
  for (const key of knownKeys) {
    if (rateLimits[key]) {
      consumedKeys.add(key);
      // In a Spark snapshot, primary and secondary describe the SPARK pool, not the
      // main Codex pool, so both must be remapped. Mapping only primary dropped
      // Spark's weekly window entirely: on 2026-09-03 the dashboard reported Spark
      // at 0 percent (its empty 5-hour window) while the weekly window was at 100
      // percent and the provider refused every Spark call for five more days.
      let effectiveKey = key;
      if (isSparkSnapshot && !rateLimits.spark) {
        if (key === "primary") effectiveKey = "spark";
        else if (key === "secondary") effectiveKey = "spark_weekly";
      }
      const w = windowFromRateLimit(effectiveKey, rateLimits[key]);
      if (w) windows.push(w);
    }
  }

  for (const [key, value] of Object.entries(rateLimits)) {
    if (consumedKeys.has(key)) continue;
    if (value && typeof value === "object" && ("used_percent" in value || "used_percentage" in value || "window_minutes" in value || "resets_at" in value)) {
      const w = windowFromRateLimit(key, value);
      if (w) windows.push(w);
    }
  }

  return windows;
}

/**
 * Lists every rollout file with mtime >= now-horizonMs. If NONE fall within the horizon
 * (e.g. Anthony hasn't touched Codex in days), falls back to the single newest file by
 * mtime so the provider still shows something rather than going empty after idle.
 *
 * @param {string} sessionsDir
 * @param {number} horizonMs
 * @returns {Promise<Array<{path: string, mtimeMs: number, size: number}>>}
 */
async function recentRolloutFiles(sessionsDir, horizonMs) {
  const files = await listRolloutFiles(sessionsDir);
  const stats = [];
  const maybeYield = makeLoopYielder(25);
  for (const f of files) {
    await maybeYield();
    let st;
    try {
      st = await stat(f);
    } catch {
      continue;
    }
    stats.push({ path: f, mtimeMs: st.mtimeMs, size: st.size });
  }

  const now = Date.now();
  const withinHorizon = stats.filter((s) => s.mtimeMs >= now - horizonMs);
  if (withinHorizon.length > 0) return withinHorizon;
  if (stats.length === 0) return [];

  let best = stats[0];
  for (const s of stats) {
    if (s.mtimeMs > best.mtimeMs) best = s;
  }
  return [best];
}

// ---------------------------------------------------------------------------------------
// Per-file last-rate_limits-snapshot cache, keyed by (mtimeMs, size) so idle files aren't
// re-read every poll. Caches null results too (a brand-new session file with no
// rate_limits yet stays cheap to re-check). Module-level; valid only for this process's
// lifetime.
// ---------------------------------------------------------------------------------------
const limitSnapshotCache = new Map();

/** Test-only: forget every cached (mtimeMs, size) -> snapshot entry. */
export function _resetLimitSnapshotCache() {
  limitSnapshotCache.clear();
}

/**
 * Cached wrapper around readLastRateLimitSnapshot. `st` is `{mtimeMs, size}` (as returned
 * by recentRolloutFiles); when unchanged from the last read, the cached result (including a
 * cached null) is returned without touching the filesystem again.
 */
async function readLastRateLimitSnapshotCached(filePath, st) {
  const cached = limitSnapshotCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.snapshot;
  }
  const snapshot = await readLastRateLimitSnapshot(filePath);
  limitSnapshotCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, snapshot });
  return snapshot;
}

/**
 * Picks the candidate whose snapshot's embedded rollout-line `timestamp` is newest; falls
 * back to the file's mtime when that snapshot has no parseable `ts`. Pure. Exported for
 * tests.
 *
 * @param {Array<{snapshot: {ts?: string|null}, mtimeMs: number}>} candidates
 * @returns {{snapshot: object, mtimeMs: number}|null}
 */
export function pickNewestSnapshot(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  let best = null;
  let bestTime = -Infinity;
  for (const c of candidates) {
    if (!c || !c.snapshot) continue;
    const parsedTs = c.snapshot.ts ? Date.parse(c.snapshot.ts) : NaN;
    const effectiveTime = Number.isFinite(parsedTs) ? parsedTs : c.mtimeMs;
    if (best === null || effectiveTime > bestTime) {
      best = c;
      bestTime = effectiveTime;
    }
  }
  return best;
}

async function listRolloutFiles(sessionsDir) {
  const pattern = path.join(sessionsDir, "*", "*", "*", "rollout-*.jsonl");
  const files = await globSafe(pattern);
  if (files !== null) return files;
  return manualWalkRollouts(sessionsDir);
}

async function globSafe(pattern) {
  try {
    const out = [];
    for await (const f of glob(pattern)) out.push(f);
    return out;
  } catch {
    return null;
  }
}

async function manualWalkRollouts(sessionsDir) {
  const files = [];
  try {
    const years = await readdir(sessionsDir, { withFileTypes: true });
    for (const y of years) {
      if (!y.isDirectory()) continue;
      const yearDir = path.join(sessionsDir, y.name);
      const months = await readdir(yearDir, { withFileTypes: true }).catch(() => []);
      for (const m of months) {
        if (!m.isDirectory()) continue;
        const monthDir = path.join(yearDir, m.name);
        const days = await readdir(monthDir, { withFileTypes: true }).catch(() => []);
        for (const d of days) {
          if (!d.isDirectory()) continue;
          const dayDir = path.join(monthDir, d.name);
          const entries = await readdir(dayDir, { withFileTypes: true }).catch(() => []);
          for (const entry of entries) {
            if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
              files.push(path.join(dayDir, entry.name));
            }
          }
        }
      }
    }
  } catch {
    // ~/.codex/sessions doesn't exist yet - nothing to scan
  }
  return files;
}

/**
 * Reads a rollout file (tail-only for files over 5MB, per the perf note in the spec) and
 * does a single forward pass tracking the *last* seen model and rate_limits snapshot -
 * equivalent to scanning backward for "last", but simpler with a bounded tail chunk.
 */
async function readLastRateLimitSnapshot(filePath) {
  let text;
  try {
    const st = await stat(filePath);
    if (st.size > LARGE_FILE_BYTES) {
      const fh = await open(filePath, "r");
      try {
        const start = Math.max(0, st.size - TAIL_READ_BYTES);
        const length = st.size - start;
        const buf = Buffer.alloc(length);
        await fh.read(buf, 0, length, start);
        text = buf.toString("utf8");
      } finally {
        await fh.close();
      }
    } else {
      text = await readFile(filePath, "utf8");
    }
  } catch {
    return null;
  }

  let model = null;
  let rateLimits = null;
  let contextWindow = null;
  let ts = null;

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue; // e.g. a partial line at the start of a tail-truncated chunk
    }

    const payload = obj?.payload;
    if (!payload || typeof payload !== "object") continue;

    if (obj.type === "turn_context" && typeof payload.model === "string") {
      model = payload.model;
    } else if (
      payload.type === "thread_settings_applied" &&
      typeof payload.thread_settings?.model === "string"
    ) {
      model = payload.thread_settings.model;
    } else if (payload.type === "token_count" && payload.rate_limits && typeof payload.rate_limits === "object") {
      rateLimits = payload.rate_limits;
      ts = obj.timestamp ?? ts;
      if (typeof payload.info?.model_context_window === "number") {
        contextWindow = payload.info.model_context_window;
      }
    }
  }

  if (!rateLimits) return null;
  return { rateLimits, model, contextWindow, ts };
}

/**
 * Optional freshness fallback: GET https://chatgpt.com/backend-api/wham/usage with the
 * Codex CLI's own auth. Parsed defensively against several plausible response shapes since
 * this isn't a documented/stable API; any failure or unrecognized shape throws so the
 * caller falls back to the JSONL snapshot.
 */
async function fetchWhamUsage(codexDir) {
  const raw = await readFile(path.join(codexDir, "auth.json"), "utf8");
  const auth = JSON.parse(raw);
  const accessToken = auth?.tokens?.access_token;
  const accountId = auth?.tokens?.account_id;
  if (!accessToken) throw new Error("no Codex access token in ~/.codex/auth.json");

  const res = await fetch("https://chatgpt.com/backend-api/wham/usage", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(accountId ? { "ChatGPT-Account-Id": accountId } : {}),
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Origin: "https://chatgpt.com",
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`wham/usage returned HTTP ${res.status}`);

  const body = await res.json();
  // Observed live shape (2026-07): { plan_type, rate_limit: { primary_window: { used_percent,
  // limit_window_seconds, reset_after_seconds, reset_at }, secondary_window } }
  const primaryRaw =
    body?.rate_limit?.primary_window ??
    body?.primary_window ?? body?.five_hour ?? body?.rate_limits?.primary ?? null;
  const secondaryRaw =
    body?.rate_limit?.secondary_window ??
    body?.secondary_window ?? body?.weekly ?? body?.rate_limits?.secondary ?? null;

  const windows = [];
  const primary = normalizeWhamWindow("primary", primaryRaw);
  if (primary) windows.push(primary);
  const secondary = normalizeWhamWindow("secondary", secondaryRaw);
  if (secondary) windows.push(secondary);

  if (Array.isArray(body?.additional_rate_limits)) {
    for (const item of body.additional_rate_limits) {
      if (!item || typeof item !== "object") continue;
      const name = (item.limit_name || item.metered_feature || "").toLowerCase();
      if (name.includes("spark")) {
        // The provider states availability outright. Carry it, because a percentage
        // alone cannot express "this pool is refusing calls right now".
        const limitReached =
          item.rate_limit?.limit_reached === true || item.rate_limit?.allowed === false;
        const mark = (w) => (w && limitReached ? { ...w, limitReached: true } : w);

        const sparkWindow = mark(normalizeWhamWindow("spark", item.rate_limit?.primary_window));
        if (sparkWindow) windows.push(sparkWindow);
        // Spark's SECONDARY window is the weekly one, and it is what actually gates
        // Spark for days at a time. Reading only primary_window reported Spark at 0
        // percent and fully available on 2026-09-03 while its weekly window sat at
        // 100 percent and every Spark call was refused until 2026-09-08.
        const sparkWeekly = mark(
          normalizeWhamWindow("spark_weekly", item.rate_limit?.secondary_window)
        );
        if (sparkWeekly) windows.push(sparkWeekly);
      }
    }
  }

  if (windows.length === 0) {
    throw new Error("wham/usage response had no recognizable rate-limit window fields");
  }

  return {
    windows,
    meta: {
      plan: typeof body?.plan_type === "string" ? body.plan_type : undefined,
      rateLimitReachedType: body?.rate_limit_reached_type ?? null,
    },
  };
}

function normalizeWhamWindow(key, raw) {
  if (!raw || typeof raw !== "object") return null;

  const utilization =
    typeof raw.used_percent === "number"
      ? raw.used_percent
      : typeof raw.percent_used === "number"
      ? raw.percent_used
      : null;
  if (utilization == null) return null;

  let resetsAt = null;
  if (typeof raw.reset_at === "number") {
    resetsAt = new Date(raw.reset_at * 1000).toISOString();
  } else if (typeof raw.resets_in_seconds === "number") {
    resetsAt = new Date(Date.now() + raw.resets_in_seconds * 1000).toISOString();
  } else if (typeof raw.reset_after_seconds === "number") {
    resetsAt = new Date(Date.now() + raw.reset_after_seconds * 1000).toISOString();
  } else if (typeof raw.reset_time_ms === "number") {
    resetsAt = new Date(raw.reset_time_ms).toISOString();
  } else if (typeof raw.resets_at === "number") {
    resetsAt = new Date(raw.resets_at * 1000).toISOString();
  } else if (typeof raw.resets_at === "string") {
    resetsAt = raw.resets_at;
  }

  const minutes =
    typeof raw.window_minutes === "number"
      ? raw.window_minutes
      : typeof raw.limit_window_seconds === "number"
      ? Math.round(raw.limit_window_seconds / 60)
      : key === "primary"
      ? 300
      : key === "secondary"
      ? 10080
      : undefined;

  return {
    key,
    label: labelForWindow(key, minutes, raw),
    utilization,
    resetsAt,
    ...(minutes !== undefined ? { windowMinutes: minutes } : {}),
  };
}

// ---------------------------------------------------------------------------------------
// Events: per-model / per-project token detail measured locally from rollout files.
// ---------------------------------------------------------------------------------------

/**
 * Streams every ~/.codex/sessions/**\/rollout-*.jsonl file in line order, emitting a
 * UsageEvent per non-zero token_count delta.
 *
 * @param {object} ctx
 * @param {{get(path: string): any, save(path: string, cursor: any): void}} cursorStore
 * @returns {Promise<{events: object[], cursors: Record<string, any>}>}
 */
export async function collectEvents(ctx, cursorStore, options = {}) {
  const codexDir = ctx.config?.codexDir ?? path.join(os.homedir(), ".codex");
  const sessionsDir = path.join(codexDir, "sessions");

  const files = await listRolloutFiles(sessionsDir);
  const events = [];
  const turnMetrics = [];
  const cursors = {};
  const fullScan = Boolean(options.fullScan);
  // Cold starts still inspect every rollout path to compare its cursor. Yield
  // between files as well as between parsed lines so that the local dashboard
  // remains responsive while a large session directory is warming the DB cache.
  const maybeYield = makeLoopYielder(25);

  for (const filePath of files) {
    await maybeYield();
    let stats;
    try {
      stats = await stat(filePath);
    } catch (err) {
      ctx.log?.("warn", `codex: could not stat ${path.basename(filePath)}: ${err.message}`);
      continue;
    }

    // PERF: the jsonl-cursor module's own cursor already carries {mtime, bytesRead}; skip
    // the read entirely when neither has moved since last time (nothing new to ingest).
    const persistedCursor = cursorStore.get(filePath) ?? null;
    const prevCursor = fullScan ? null : persistedCursor;
    if (
      !fullScan &&
      prevCursor &&
      typeof prevCursor.bytesRead === "number" &&
      prevCursor.mtime === stats.mtime.toISOString() &&
      prevCursor.bytesRead === stats.size
    ) {
      continue;
    }

    // The rollout state machine (active model, running totals, subagent flag, session id,
    // project) isn't expressible through cursorStore: db.js's file_cursors table (see
    // collector/lib/db.js getCursor/saveCursor) is hard-typed to jsonl-cursor's own
    // {inode, bytesRead, mtime, lineCount} shape and silently drops any other fields we'd
    // try to smuggle through it. Instead we cache the live parser in memory for this
    // process's lifetime, and on a cold start for a file that was already partially read
    // (a real cursor exists with bytesRead > 0, but we have no in-memory parser for it),
    // we silently replay just that already-consumed byte range through a fresh parser to
    // rebuild its state before resuming incremental reads.
    const fileBasename = path.basename(filePath);
    const parser = fullScan
      ? createRolloutParser(fileBasename)
      : await getOrRebuildParser(filePath, fileBasename, prevCursor);

    let result;
    try {
      result = await readNewLines(filePath, prevCursor);
    } catch (err) {
      ctx.log?.("warn", `codex: failed reading ${fileBasename}: ${err.message}`);
      continue;
    }

    for (const { lineNo, text } of result.lines ?? []) {
      await maybeYield(); // keep the daemon's HTTP server responsive during big batches
      if (!text || !text.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        continue; // malformed rollout line - tolerate and move on
      }
      const ts = typeof obj.timestamp === "string" ? obj.timestamp : null;
      const event = parser.feed(obj, lineNo, ts);
      if (event) events.push(event);
      const metrics = parser.drainTurnMetrics();
      if (metrics.length) turnMetrics.push(...metrics);
    }

    cursorStore.save(filePath, result.cursor ?? null);
    cursors[filePath] = result.cursor ?? null;
    if (fullScan) parserCache.set(filePath, parser);
  }

  return { events, turnMetrics, cursors };
}

// In-memory cache of live parsers, one per rollout file, valid only for this process's
// lifetime (see the long comment above the call site in collectEvents for why this can't
// live in cursorStore).
const parserCache = new Map();

/**
 * Returns the cached live parser for `filePath` if this process already has one; otherwise
 * creates a fresh parser and, if the file was already partially consumed in an earlier
 * process (a real jsonl-cursor cursor with bytesRead > 0 exists), silently replays exactly
 * that already-read byte range through it first so model/totals/session/project state is
 * correct before we resume incremental reads. Replay only ever happens once per file per
 * process (the result is cached), and only for files with new data since last cursor -
 * files with no new data are skipped by the caller before this is reached.
 */
async function getOrRebuildParser(filePath, fileBasename, cursor) {
  const cached = parserCache.get(filePath);
  if (cached) return cached;

  const parser = createRolloutParser(fileBasename);
  if (cursor && typeof cursor.bytesRead === "number" && cursor.bytesRead > 0) {
    await replayForState(filePath, cursor.bytesRead, parser);
  }
  parserCache.set(filePath, parser);
  return parser;
}

async function replayForState(filePath, uptoBytes, parser) {
  let text;
  try {
    const fh = await open(filePath, "r");
    try {
      const buf = Buffer.alloc(uptoBytes);
      await fh.read(buf, 0, uptoBytes, 0);
      text = buf.toString("utf8");
    } finally {
      await fh.close();
    }
  } catch {
    return; // can't replay - proceed with fresh (imperfect but non-fatal) state
  }

  let lineNo = 0;
  const maybeYield = makeLoopYielder();
  for (const raw of text.split("\n")) {
    lineNo++;
    await maybeYield(); // replay can cover a whole large file — never freeze the daemon for it
    const line = raw.trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    parser.feed(obj, lineNo, typeof obj.timestamp === "string" ? obj.timestamp : null);
    parser.drainTurnMetrics();
    // Return value (a UsageEvent) is intentionally discarded here - replay only exists to
    // rebuild internal state, not to re-emit events already counted in a prior process.
  }
}

/**
 * Encapsulates the per-file rollout state machine (active model, running token totals,
 * subagent flag, session id, project) so collectEvents can feed it lines one at a time.
 *
 * getState()/setState() are exposed for tests and for the in-memory replay path above;
 * they are NOT used to persist state through cursorStore (see the comment above
 * getOrRebuildParser for why that doesn't work with this project's db.js).
 *
 * Exported (pure, no I/O) for tests.
 *
 * @param {string} [fileBasename] - used to build requestId = `${fileBasename}:${lineNo}`
 */
export function createRolloutParser(fileBasename = "unknown") {
  let model = null;
  let effort = null;
  let speedMode = null;
  let turnId = null;
  let turnStartedAt = null;
  let turnOutputTokens = 0;
  let lastTotals = null;
  let subagentActive = false;
  let sessionId = null;
  let project = null;
  const pendingTurnMetrics = [];

  return {
    /**
     * @param {object} obj - one parsed rollout JSONL line
     * @param {number} lineNo
     * @param {string|null} [ts] - line timestamp; falls back to obj.timestamp, then now
     * @returns {object|null} UsageEvent, or null if this line produced no billable delta
     */
    feed(obj, lineNo, ts) {
      if (!obj || typeof obj !== "object") return null;

      if (obj.type === "session_meta") {
        const payload = obj.payload ?? {};
        sessionId = payload.id || payload.session_id || sessionId;
        const cwd = payload.cwd;
        project = typeof cwd === "string" && cwd.trim() ? path.basename(cwd) : "codex";
        return null;
      }

      const payload = obj.payload;
      if (!payload || typeof payload !== "object") return null;

      if (obj.type === "turn_context") {
        if (typeof payload.model === "string") model = payload.model;
        const nextTurnId = stringOrNull(payload.turn_id ?? payload.turnId);
        if (!nextTurnId || nextTurnId !== turnId) {
          turnId = nextTurnId || `${sessionId ?? fileBasename}:turn:${lineNo}`;
          turnStartedAt = ts ?? obj.timestamp ?? new Date().toISOString();
          turnOutputTokens = 0;
          speedMode = null;
        }
        effort = firstString(payload.effort, payload.reasoning_effort, payload.collaboration_mode?.settings?.reasoning_effort);
        speedMode = firstString(payload.service_tier, payload.collaboration_mode?.settings?.service_tier) || speedMode;
        subagentActive = false;
        return null;
      }

      if (payload.type === "thread_settings_applied") {
        const settings = payload.thread_settings ?? {};
        const m = settings.model;
        if (typeof m === "string") model = m;
        effort = firstString(settings.reasoning_effort, settings.effort) || effort;
        speedMode = firstString(settings.service_tier, settings.speed_tier) || speedMode;
        return null;
      }

      if (payload.type === "sub_agent_activity") {
        subagentActive = true;
        return null;
      }

      if (payload.type === "task_complete") {
        const completedAt = isoFromEpoch(payload.completed_at ?? payload.completedAt) || ts;
        const durationMs = nonNegativeInteger(payload.duration_ms ?? payload.durationMs);
        const timeToFirstTokenMs = nonNegativeInteger(
          payload.time_to_first_token_ms ?? payload.timeToFirstTokenMs
        );
        const turnKey = stringOrNull(payload.turn_id ?? payload.turnId) || turnId || `${sessionId ?? fileBasename}:task:${lineNo}`;
        pendingTurnMetrics.push({
          provider: "codex",
          turnId: turnKey,
          sessionId: sessionId ?? fileBasename,
          project: project ?? "codex",
          model: model ?? "unknown",
          effort,
          speedMode,
          startedAt: turnStartedAt,
          completedAt,
          durationMs,
          timeToFirstTokenMs,
          outputTokens: turnOutputTokens,
          outputTokensPerSec: outputTokensPerSecond(turnOutputTokens, durationMs, timeToFirstTokenMs),
          source: "codex_rollout",
        });
        return null;
      }

      if (payload.type === "token_count") {
        const totals = payload.info?.total_token_usage;
        if (!totals || typeof totals !== "object") return null;

        const current = {
          input_tokens: numOr0(totals.input_tokens),
          cached_input_tokens: numOr0(totals.cached_input_tokens),
          output_tokens: numOr0(totals.output_tokens),
          reasoning_output_tokens: numOr0(totals.reasoning_output_tokens),
        };
        const prev = lastTotals ?? {
          input_tokens: 0,
          cached_input_tokens: 0,
          output_tokens: 0,
          reasoning_output_tokens: 0,
        };

        // Clamp negatives to 0 - thread rollbacks can shrink recorded totals.
        const delta = {
          input_tokens: clamp0(current.input_tokens - prev.input_tokens),
          cached_input_tokens: clamp0(current.cached_input_tokens - prev.cached_input_tokens),
          output_tokens: clamp0(current.output_tokens - prev.output_tokens),
          reasoning_output_tokens: clamp0(current.reasoning_output_tokens - prev.reasoning_output_tokens),
        };
        lastTotals = current;
        turnOutputTokens += delta.output_tokens;

        const totalDelta =
          delta.input_tokens + delta.cached_input_tokens + delta.output_tokens + delta.reasoning_output_tokens;
        if (totalDelta === 0) return null; // skip zero-delta events

        return {
          provider: "codex",
          sessionId: sessionId ?? fileBasename,
          project: project ?? "codex",
          model: model ?? "unknown",
          ts: ts ?? obj.timestamp ?? new Date().toISOString(),
          requestId: `${fileBasename}:${lineNo}`,
          input: clamp0(delta.input_tokens - delta.cached_input_tokens),
          output: delta.output_tokens,
          cacheCreation: 0,
          cacheRead: delta.cached_input_tokens,
          cacheCreation1h: 0,
          cacheCreation5m: 0,
          webSearch: 0,
          webFetch: 0,
          reasoningOutput: delta.reasoning_output_tokens,
          isSubagent: subagentActive ? 1 : 0,
        };
      }

      return null;
    },

    /** Snapshot the accumulated state so it can be persisted via cursorStore. */
    getState() {
      return {
        model,
        effort,
        speedMode,
        turnId,
        turnStartedAt,
        turnOutputTokens,
        lastTotals,
        subagentActive,
        sessionId,
        project,
      };
    },

    /** Restore accumulated state from a prior getState() snapshot. */
    setState(state) {
      if (!state || typeof state !== "object") return;
      if (typeof state.model === "string") model = state.model;
      if (typeof state.effort === "string") effort = state.effort;
      if (typeof state.speedMode === "string") speedMode = state.speedMode;
      if (typeof state.turnId === "string") turnId = state.turnId;
      if (typeof state.turnStartedAt === "string") turnStartedAt = state.turnStartedAt;
      if (typeof state.turnOutputTokens === "number") turnOutputTokens = state.turnOutputTokens;
      if (state.lastTotals && typeof state.lastTotals === "object") lastTotals = state.lastTotals;
      if (typeof state.subagentActive === "boolean") subagentActive = state.subagentActive;
      if (typeof state.sessionId === "string") sessionId = state.sessionId;
      if (typeof state.project === "string") project = state.project;
    },

    /** Return and clear metrics emitted since the last call. */
    drainTurnMetrics() {
      return pendingTurnMetrics.splice(0, pendingTurnMetrics.length);
    },
  };
}

function numOr0(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function clamp0(n) {
  return n > 0 ? n : 0;
}

function stringOrNull(value) {
  return typeof value === "string" && value.trim() ? value : null;
}

function firstString(...values) {
  for (const value of values) {
    const result = stringOrNull(value);
    if (result) return result;
  }
  return null;
}

function nonNegativeInteger(value) {
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value)) : null;
}

function isoFromEpoch(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function outputTokensPerSecond(outputTokens, durationMs, timeToFirstTokenMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || outputTokens <= 0) return null;
  const generationMs = Math.max(1, durationMs - (timeToFirstTokenMs || 0));
  return outputTokens / (generationMs / 1000);
}
