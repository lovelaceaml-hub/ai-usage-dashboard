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
import { mkdir, rename, writeFile } from "node:fs/promises";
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

async function snapshotRateLimits(rateLimits) {
  const dataDir = projectDataDir();
  const targetPath = path.join(dataDir, "claude-ratelimits.json");

  // Tolerate missing/extra keys - normalize only the two buckets we know about, pass
  // everything else through untouched.
  const normalized = { ...rateLimits };
  if (normalized.five_hour) normalized.five_hour = normalizeBucket(normalized.five_hour);
  if (normalized.seven_day) normalized.seven_day = normalizeBucket(normalized.seven_day);

  const snapshot = { capturedAt: new Date().toISOString(), rate_limits: normalized };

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
