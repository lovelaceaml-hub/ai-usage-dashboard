#!/bin/bash
# refresh-claude-auth.sh — keep the Claude Code OAuth token fresh so the
# collector's real-time oauth_api path never goes dark.
#
# WHY THIS EXISTS
#   The collector daemon reads the Claude Code OAuth token from the Keychain but
#   is NEVER allowed to refresh it itself (only the official `claude` CLI owns
#   refresh). The access token lives exactly 8 hours. If nobody runs `claude`
#   for a stretch, the token expires and the dashboard falls back to the stale
#   statusline snapshot. This script runs the official CLI on a schedule (and
#   on demand, kicked by the collector) so the token stays valid.
#
# WHAT IT DOES
#   1. Reads expiresAt from the "Claude Code-credentials" Keychain entry.
#   2. If the token still has > 5 hours of life left, it logs "still fresh" and
#      exits 0 (no work to do).
#   3. Otherwise it runs `claude -p "ok" --model haiku`, which makes the CLI use
#      its refresh token to mint a new access token (works even from a fully
#      expired state; `claude --version` does NOT refresh).
#
# It NEVER prints token values, NEVER writes the Keychain itself, and NEVER
# errors out in a way that would make launchd retry-loop — any problem just logs
# and exits 0.
set -uo pipefail

# --- Resolve repo root relative to this script ------------------------------
PROJECT="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="$PROJECT/data"
LOG_FILE="$DATA_DIR/claude-refresh.log"
KEYCHAIN_SERVICE="Claude Code-credentials"
FRESH_THRESHOLD_MS=$((5 * 60 * 60 * 1000))   # > 5h remaining => skip
REFRESH_TIMEOUT_SECS=120
MAX_LOG_BYTES=$((100 * 1024))                 # rotate the log past ~100KB

mkdir -p "$DATA_DIR"

# --- Log rotation: simple truncate-and-restart ------------------------------
if [ -f "$LOG_FILE" ]; then
  LOG_SIZE=$(stat -f %z "$LOG_FILE" 2>/dev/null || echo 0)
  if [ "$LOG_SIZE" -gt "$MAX_LOG_BYTES" ]; then
    : > "$LOG_FILE"
    printf '%s [info] log rotated (was %s bytes)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$LOG_SIZE" >> "$LOG_FILE"
  fi
fi

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$LOG_FILE"
}

# --- Resolve node (launchd has no PATH/nvm), same style as run-collector.sh -
NODE_BIN=""
if [ -x /usr/local/bin/node ]; then
  NODE_BIN="/usr/local/bin/node"
elif [ -d "$HOME/.nvm/versions/node" ]; then
  NODE_BIN="$(ls -d "$HOME/.nvm/versions/node"/*/bin/node 2>/dev/null | sort -V | tail -1 || true)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node 2>/dev/null || true)"
fi

# --- Skip-if-fresh guard ----------------------------------------------------
# Read expiresAt (epoch ms) via the Keychain, parsed with node. Any failure
# here => log and exit 0 (never error-loop).
RAW="$(security find-generic-password -s "$KEYCHAIN_SERVICE" -w 2>/dev/null || true)"
if [ -z "$RAW" ]; then
  log "[info] could not read Keychain entry '$KEYCHAIN_SERVICE' (empty/absent); skipping"
  exit 0
fi

EXPIRES_AT=""
if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then
  # Parse only positive numeric expiresAt; print nothing else, never the token.
  EXPIRES_AT="$(printf '%s' "$RAW" | "$NODE_BIN" -e '
    let s = "";
    process.stdin.on("data", d => s += d);
    process.stdin.on("end", () => {
      try {
        const v = JSON.parse(s)?.claudeAiOauth?.expiresAt;
        if (typeof v === "number" && Number.isFinite(v) && v > 0) process.stdout.write(String(v));
      } catch { /* print nothing on parse failure */ }
    });
  ' 2>/dev/null || true)"
else
  log "[warn] no node found to parse Keychain expiresAt; proceeding to refresh attempt"
fi

if [ -n "$EXPIRES_AT" ]; then
  NOW_MS=$(( $(date +%s) * 1000 ))
  REMAINING_MS=$(( EXPIRES_AT - NOW_MS ))
  if [ "$REMAINING_MS" -gt "$FRESH_THRESHOLD_MS" ]; then
    REMAINING_MIN=$(( REMAINING_MS / 60000 ))
    log "[info] token still fresh (~${REMAINING_MIN} min left), skipping"
    exit 0
  fi
fi

# --- Resolve the claude CLI (launchd has no PATH) ---------------------------
# The binary commonly lives at ~/.local/bin/claude or in an nvm bin dir. Probe
# the likely spots, then fall back to `command -v claude` after sourcing the
# user's profile. Log which path we used.
CLAUDE_BIN=""
for cand in \
  "$HOME/.local/bin/claude" \
  "$HOME/.claude/local/claude" \
  "/opt/homebrew/bin/claude" \
  "/usr/local/bin/claude"; do
  if [ -x "$cand" ]; then CLAUDE_BIN="$cand"; break; fi
done
if [ -z "$CLAUDE_BIN" ]; then
  for cand in "$HOME/.nvm/versions/node"/*/bin/claude; do
    if [ -x "$cand" ]; then CLAUDE_BIN="$cand"; break; fi
  done
fi
if [ -z "$CLAUDE_BIN" ]; then
  # Last resort: source a login profile so `command -v` can find it.
  # shellcheck disable=SC1090
  [ -f "$HOME/.zprofile" ] && . "$HOME/.zprofile" >/dev/null 2>&1 || true
  # shellcheck disable=SC1090
  [ -f "$HOME/.profile" ] && . "$HOME/.profile" >/dev/null 2>&1 || true
  CLAUDE_BIN="$(command -v claude 2>/dev/null || true)"
fi

if [ -z "$CLAUDE_BIN" ] || [ ! -x "$CLAUDE_BIN" ]; then
  log "[warn] could not locate the 'claude' CLI on disk; cannot refresh (skipping)"
  exit 0
fi

# Make sure node is on PATH for the CLI itself (it is a Node program).
if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then
  export PATH="$(dirname "$NODE_BIN"):$PATH"
fi

# --- Concurrency guard ------------------------------------------------------
# Claude's OAuth refresh token is SINGLE-USE: every renewal invalidates the old
# refresh token and issues a new one. If this script renews at the same moment
# another `claude` process does (an interactive session, The Room, any headless
# run), one of the two burns a dead refresh token and Anthropic kills the whole
# session — that is the recurring "run /login" logout. Any live claude process
# will renew the token itself when needed, so when one exists we simply skip.
if pgrep -x claude >/dev/null 2>&1; then
  log "[info] another claude process is running — it owns the refresh; skipping"
  exit 0
fi

log "[info] token near/at expiry — refreshing via $CLAUDE_BIN"

# --- Run the refresh, bounded by a timeout ----------------------------------
# Prefer a real `timeout`/`gtimeout` if present; otherwise use a portable
# background-and-kill fallback so a hung CLI can never wedge the schedule.
run_with_timeout() {
  local secs="$1"; shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$secs" "$@"
    return $?
  fi
  if command -v gtimeout >/dev/null 2>&1; then
    gtimeout "$secs" "$@"
    return $?
  fi
  # Portable fallback: run in background, kill if it overruns.
  "$@" &
  local cmd_pid=$!
  ( sleep "$secs"; kill "$cmd_pid" 2>/dev/null ) &
  local watcher_pid=$!
  wait "$cmd_pid" 2>/dev/null
  local rc=$?
  kill "$watcher_pid" 2>/dev/null || true
  return "$rc"
}

STATE_FILE="$DATA_DIR/claude-auth-state.json"

if run_with_timeout "$REFRESH_TIMEOUT_SECS" "$CLAUDE_BIN" -p "ok" --model haiku >/dev/null 2>&1; then
  log "[info] refresh completed (claude CLI exited 0)"
  rm -f "$STATE_FILE" 2>/dev/null || true
else
  rc=$?
  if [ "$rc" -eq 124 ]; then
    log "[warn] refresh timed out after ${REFRESH_TIMEOUT_SECS}s"
    printf '{"authenticated":false,"reason":"Refresh timed out","updatedAt":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE_FILE" 2>/dev/null || true
  else
    log "[warn] claude CLI exited $rc during refresh (token may still be renewed; will retry next cycle)"
    printf '{"authenticated":false,"reason":"OAuth session expired and could not be refreshed","updatedAt":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE_FILE" 2>/dev/null || true
  fi
fi

exit 0
