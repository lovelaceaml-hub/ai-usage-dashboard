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
import { fileURLToPath } from "node:url";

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

  // Tolerate missing/extra keys - normalize only the two buckets we know about, pass
  // everything else through untouched. Every bucket in the NEW payload gets its own
  // capturedAt stamped inside it (desktop payloads only ever carry five_hour; seven_day
  // shows up occasionally and must not get overwritten by a five_hour-only render).
  const normalized = { ...rateLimits };
  if (normalized.five_hour) normalized.five_hour = { ...normalizeBucket(normalized.five_hour), capturedAt: now };
  if (normalized.seven_day) normalized.seven_day = { ...normalizeBucket(normalized.seven_day), capturedAt: now };

  const existing = await readExistingSnapshot(targetPath);
  const existingRateLimits =
    existing.rate_limits && typeof existing.rate_limits === "object" ? existing.rate_limits : {};
  const existingCapturedAt = typeof existing.capturedAt === "string" ? existing.capturedAt : null;

  // Merge: buckets present in the existing file but absent from this new payload are
  // carried forward unchanged; if a carried bucket lacks its own capturedAt (an
  // older/pre-merge snapshot), stamp it with the old file's top-level capturedAt so it
  // still has one going forward.
  const merged = {};
  for (const [key, bucket] of Object.entries(existingRateLimits)) {
    if (key in normalized) continue; // superseded by the new payload below
    if (bucket && typeof bucket === "object" && typeof bucket.capturedAt !== "string") {
      merged[key] = { ...bucket, capturedAt: existingCapturedAt };
    } else {
      merged[key] = bucket;
    }
  }
  Object.assign(merged, normalized);

  const snapshot = { capturedAt: now, rate_limits: merged };

  await mkdir(dataDir, { recursive: true });
  const tmpPath = path.join(dataDir, `.claude-ratelimits.json.tmp-${process.pid}-${Date.now()}`);
  await writeFile(tmpPath, JSON.stringify(snapshot, null, 2), "utf8");
  await rename(tmpPath, targetPath); // atomic on the same filesystem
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
    try {
      await snapshotRateLimits(rateLimits);
    } catch {
      // Never let a filesystem hiccup break the statusline itself.
    }
    const fiveHour = pct(rateLimits.five_hour);
    const sevenDay = pct(rateLimits.seven_day);
    process.stdout.write(`C 5h ${fiveHour}% · wk ${sevenDay}%`);
  } else {
    const displayName = input?.model?.display_name;
    process.stdout.write(typeof displayName === "string" ? displayName : "");
  }
}

main()
  .catch(() => {
    process.stdout.write(""); // absolute last resort
  })
  .finally(() => {
    process.exit(0);
  });
