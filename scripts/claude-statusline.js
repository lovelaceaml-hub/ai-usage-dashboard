#!/usr/bin/env node
/**
 * scripts/claude-statusline.js
 *
 * Meant to be configured as Claude Code's `statusLine` command. Claude Code pipes a JSON
 * object describing the current session (model, rate limits, etc.) to this script's stdin
 * on every prompt render and expects one line of plain text back on stdout.
 *
 * Side effect: whenever the input includes `.rate_limits`, we snapshot it to
 * data/claude-ratelimits.json so collector/providers/claude.js can fall back to it when the
 * OAuth usage endpoint can't be reached — e.g. an expired Keychain token that only Claude
 * Code itself (not this daemon) is allowed to refresh.
 *
 * This runs on every statusline render, so a failure here must never break the user's
 * Claude Code prompt: everything is wrapped, we always print *something*, and we always
 * exit 0.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function projectDataDir() {
  // Test-only override so tests never touch the real project data dir.
  if (process.env.CLAUDE_STATUSLINE_DATA_DIR) {
    return process.env.CLAUDE_STATUSLINE_DATA_DIR;
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(scriptDir, "..");
  return path.join(projectRoot, "data");
}

/** The documented field is `used_percentage`; tolerate `utilization` as an alias. */
function normalizeBucket(bucket) {
  if (!bucket || typeof bucket !== "object") return bucket;
  const out = { ...bucket };
  if (typeof out.used_percentage !== "number" && typeof out.utilization === "number") {
    out.used_percentage = out.utilization;
  }
  return out;
}

// --- Choosing between two readings of the same bucket ----------------------------------
//
// Every Claude Code session renders this statusline with the rate-limit numbers *it* last
// saw, and several sessions run at once. An idle one keeps re-rendering figures that froze
// hours ago, so "last writer wins" made this file flip between three different 5-hour
// windows every few seconds (2026-08-06: 0% resetting 12:40Z, 19% resetting 07:40Z, 19%
// resetting 02:40Z — the last two already over). The dashboard then showed whichever
// reading happened to land last.
//
// Two facts make a correct choice possible without knowing which session is freshest:
// usage only ever rises inside a window, and every reading carries its window's reset
// time. So a reading whose window has already ended is dead information, and between two
// readings of the SAME window the higher number is necessarily the later observation.

/** Clock skew allowed when deciding whether two readings describe the same window. */
const BOUNDARY_TOLERANCE_MS = 60_000;

/**
 * No reading may be defended forever. If what we hold has not been re-confirmed in this
 * long, accept whatever arrives instead — so a genuine quota top-up (which lowers usage
 * without moving the reset) can never be locked out permanently.
 */
const PIN_LIMIT_MS = 6 * 60 * 60 * 1000;

/** Window reset instant in epoch ms; NaN when absent or unparseable. */
function resetMs(bucket) {
  const raw = bucket && typeof bucket === "object" ? bucket.resets_at : null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw * 1000;
  if (typeof raw === "string") {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

/** Usage percentage, or null when this reading carries none. */
function utilOf(bucket) {
  if (!bucket || typeof bucket !== "object") return null;
  if (typeof bucket.used_percentage === "number") return bucket.used_percentage;
  if (typeof bucket.utilization === "number") return bucket.utilization;
  return null;
}

/** When this reading was last confirmed, in epoch ms; NaN when unknown. */
function capturedMs(bucket, fallbackIso) {
  const iso =
    bucket && typeof bucket === "object" && typeof bucket.capturedAt === "string"
      ? bucket.capturedAt
      : fallbackIso;
  const ms = typeof iso === "string" ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Decide which of two readings of one bucket to keep.
 *
 * @returns {"incoming"|"stored"|"confirm"} `confirm` means the two agree, so the stored
 *   reading stays but is re-stamped as seen now.
 */
export function chooseReading(stored, incoming, nowMs, storedCapturedMs) {
  if (!stored || typeof stored !== "object") return "incoming";
  if (!incoming || typeof incoming !== "object") return "stored";

  const inReset = resetMs(incoming);
  const stReset = resetMs(stored);
  // A window with no reset time can't be shown to have ended, so treat it as live.
  const inLive = !Number.isFinite(inReset) || inReset > nowMs - BOUNDARY_TOLERANCE_MS;
  const stLive = !Number.isFinite(stReset) || stReset > nowMs - BOUNDARY_TOLERANCE_MS;

  // A window that already ended says nothing about the one running now.
  if (!inLive && stLive) return "stored";
  if (inLive && !stLive) return "incoming";

  if (Number.isFinite(storedCapturedMs) && nowMs - storedCapturedMs > PIN_LIMIT_MS) {
    return "incoming";
  }

  if (Number.isFinite(inReset) && Number.isFinite(stReset)) {
    if (inReset > stReset + BOUNDARY_TOLERANCE_MS) return "incoming"; // a newer window
    if (inReset < stReset - BOUNDARY_TOLERANCE_MS) return "stored"; // an older window
  } else if (Number.isFinite(stReset)) {
    return "stored"; // the reading we hold knows its window; this one doesn't
  } else if (Number.isFinite(inReset)) {
    return "incoming";
  }

  // Same window: usage only rises, so the larger number is the later observation.
  const inUtil = utilOf(incoming);
  const stUtil = utilOf(stored);
  if (inUtil == null) return "stored";
  if (stUtil == null) return "incoming";
  if (inUtil > stUtil) return "incoming";
  if (inUtil === stUtil) return "confirm";
  return "stored";
}

function pct(bucket) {
  if (!bucket || typeof bucket !== "object") return "?";
  const v = typeof bucket.used_percentage === "number" ? bucket.used_percentage : bucket.utilization;
  return typeof v === "number" ? Math.round(v) : "?";
}

/** Reads the existing snapshot file, if any. Absent or corrupt -> {} (never throws). */
async function readExistingSnapshot(targetPath) {
  try {
    const raw = await readFile(targetPath, "utf8");
    const data = JSON.parse(raw);
    if (data && typeof data === "object") return data;
  } catch {
    // absent (first run) or corrupt (partial write, bad JSON) - treat as empty
  }
  return {};
}

async function snapshotRateLimits(rateLimits) {
  const dataDir = projectDataDir();
  const targetPath = path.join(dataDir, "claude-ratelimits.json");
  const now = new Date().toISOString();

  const nowMs = Date.parse(now);

  const existing = await readExistingSnapshot(targetPath);
  const existingRateLimits =
    existing.rate_limits && typeof existing.rate_limits === "object" ? existing.rate_limits : {};
  const existingCapturedAt = typeof existing.capturedAt === "string" ? existing.capturedAt : null;

  // Start from everything already on file. Buckets this payload doesn't mention are
  // carried forward untouched; a carried bucket with no capturedAt of its own (an
  // older/pre-merge snapshot) inherits the old file's top-level one so it still has one.
  const merged = {};
  for (const [key, bucket] of Object.entries(existingRateLimits)) {
    if (bucket && typeof bucket === "object" && typeof bucket.capturedAt !== "string") {
      merged[key] = { ...bucket, capturedAt: existingCapturedAt };
    } else {
      merged[key] = bucket;
    }
  }

  // Then let this payload update a bucket only where it is genuinely the better reading.
  for (const [key, bucket] of Object.entries(rateLimits)) {
    if (!bucket || typeof bucket !== "object") {
      if (!(key in merged)) merged[key] = bucket;
      continue;
    }
    const incoming = normalizeBucket(bucket);
    const stored = merged[key];
    const choice = chooseReading(stored, incoming, nowMs, capturedMs(stored, existingCapturedAt));
    if (choice === "incoming") {
      merged[key] = { ...incoming, capturedAt: now };
    } else if (choice === "confirm") {
      // Same number, seen again now — re-stamp so it doesn't look frozen.
      merged[key] = { ...stored, capturedAt: now };
    }
    // "stored": keep it, capturedAt untouched, so the collector can still tell how long
    // this number has stood still.
  }

  const snapshot = { capturedAt: now, rate_limits: merged };

  await mkdir(dataDir, { recursive: true });
  const tmpPath = path.join(dataDir, `.claude-ratelimits.json.tmp-${process.pid}-${Date.now()}`);
  await writeFile(tmpPath, JSON.stringify(snapshot, null, 2), "utf8");
  await rename(tmpPath, targetPath); // atomic on the same filesystem

  return merged;
}

async function main() {
  let input = null;
  try {
    const raw = await readStdin();
    input = raw ? JSON.parse(raw) : null;
  } catch {
    input = null; // malformed/absent input - still print a blank-ish statusline below
  }

  const rateLimits = input && typeof input === "object" ? input.rate_limits : null;

  if (rateLimits && typeof rateLimits === "object") {
    // Show the merged picture, not just this session's own reading — an idle session's
    // numbers freeze, and the prompt should agree with the dashboard.
    let shown = rateLimits;
    try {
      shown = (await snapshotRateLimits(rateLimits)) || rateLimits;
    } catch {
      // Never let a filesystem hiccup break the statusline itself.
    }
    const fiveHour = pct(shown.five_hour);
    const sevenDay = pct(shown.seven_day);
    process.stdout.write(`C 5h ${fiveHour}% · wk ${sevenDay}%`);
  } else {
    const displayName = input?.model?.display_name;
    process.stdout.write(typeof displayName === "string" ? displayName : "");
  }
}

// Only run when invoked as the statusline command; importing this file (tests) must not
// block on stdin.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .catch(() => {
      process.stdout.write(""); // absolute last resort
    })
    .finally(() => {
      process.exit(0);
    });
}
