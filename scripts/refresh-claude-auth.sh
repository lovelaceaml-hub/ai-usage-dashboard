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
LAST_RESORT_MS=$((30 * 60 * 1000))            # < 30m remaining => refresh even if a CLI is up
# Deliberately generous. Killing `claude` mid-refresh is the worst thing this
# script can do: the CLI may have already spent the single-use refresh token
# with Anthropic but not yet written the replacement to the Keychain, which
# leaves the session permanently dead and needing a manual /login. The log
# shows exactly that shape before the 2026-08-04 outage — three runs killed at
# the old 120s limit (exit 143) in the hours before the session died. A refresh
# that works takes about 7 seconds; anything still running at ten minutes is
# genuinely wedged, and by then the risk of waiting beats the risk of killing.
REFRESH_TIMEOUT_SECS=600
MAX_LOG_BYTES=$((100 * 1024))                 # rotate the log past ~100KB
LOCK_DIR="$DATA_DIR/.claude-refresh.lock"
LOCK_STALE_SECS=600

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

STATE_FILE="$DATA_DIR/claude-auth-state.json"

# Publish the login state the dashboard reads. "ok" clears any stale failure —
# without this a single failed refresh left authenticated:false on disk forever
# and the dashboard kept claiming the session was expired long after it was fine.
write_state_ok() {
  printf '{"authenticated":true,"checkedAt":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE_FILE" 2>/dev/null || true
}
write_state_failed() {
  printf '{"authenticated":false,"reason":"%s","updatedAt":"%s"}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE_FILE" 2>/dev/null || true
}
# Neither signed in nor signed out as far as this script can tell — deliberately neither
# true nor false, so the dashboard makes no claim about the sign-in either way.
write_state_unknown() {
  printf '{"authenticated":null,"reason":"%s","checkedAt":"%s"}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE_FILE" 2>/dev/null || true
}

# --- Single-writer lock -----------------------------------------------------
# The scheduled run and the collector's on-demand kickstart can fire together.
# Two refreshes at once is the exact race that burns a single-use refresh token,
# so only one copy of this script may ever be past this point.
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  LOCK_AGE=$(( $(date +%s) - $(stat -f %m "$LOCK_DIR" 2>/dev/null || date +%s) ))
  if [ "$LOCK_AGE" -gt "$LOCK_STALE_SECS" ]; then
    log "[warn] clearing stale refresh lock (${LOCK_AGE}s old)"
    rm -rf "$LOCK_DIR" 2>/dev/null || true
    mkdir "$LOCK_DIR" 2>/dev/null || { log "[warn] could not take refresh lock; skipping"; exit 0; }
  else
    log "[info] another refresh run holds the lock; skipping"
    exit 0
  fi
fi
trap 'rm -rf "$LOCK_DIR" 2>/dev/null || true' EXIT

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

# --- Keychain read ----------------------------------------------------------
# A service name does not identify one Keychain item, and treating it as if it
# did is what silently broke this script for two days. Claude Code stores its
# login under service "Claude Code-credentials", account <username>. On
# 2026-08-05 an MCP OAuth flow created a SECOND item under that same service
# name, account "unknown", holding only mcpOAuth. `find-generic-password -s`
# returns exactly one match and it returned the MCP-only one, so this script
# concluded there was no login to refresh while a valid one sat right there.
#
# So: take the bare lookup only if it actually carries claudeAiOauth; otherwise
# walk the accounts under that service and take the one that does. Secrets are
# piped, never logged, never written to disk.
claude_creds() {
  local raw acct
  raw="$(security find-generic-password -s "$KEYCHAIN_SERVICE" -w 2>/dev/null || true)"
  case "$raw" in *'"claudeAiOauth"'*) printf '%s' "$raw"; return 0 ;; esac

  [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ] && { printf '%s' "$raw"; return 0; }

  # Attribute-only dump: no secret is read here, so it cannot raise a prompt.
  # $USER first — that is where the real login has always lived.
  for acct in $(security dump-keychain 2>/dev/null | "$NODE_BIN" -e '
    let s = "";
    process.stdin.on("data", d => s += d);
    process.stdin.on("end", () => {
      const svc = process.argv[1], me = process.argv[2];
      const out = [];
      for (const b of s.split(/^keychain: /m)) {
        const sv = /"svce"<blob>="((?:[^"\\]|\\.)*)"/.exec(b);
        if (!sv || sv[1].replace(/\\(.)/g, "$1") !== svc) continue;
        const ac = /"acct"<blob>="((?:[^"\\]|\\.)*)"/.exec(b);
        if (ac) out.push(ac[1].replace(/\\(.)/g, "$1"));
      }
      const uniq = [...new Set(out)].filter(a => /^[A-Za-z0-9._-]+$/.test(a));
      uniq.sort((a, b) => (a === me ? -1 : 0) - (b === me ? -1 : 0));
      process.stdout.write(uniq.join("\n"));
    });
  ' "$KEYCHAIN_SERVICE" "${USER:-}" 2>/dev/null || true); do
    local try
    try="$(security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$acct" -w 2>/dev/null || true)"
    case "$try" in *'"claudeAiOauth"'*) printf '%s' "$try"; return 0 ;; esac
  done

  printf '%s' "$raw"
}

# --- Skip-if-fresh guard ----------------------------------------------------
# Read expiresAt (epoch ms) via the Keychain, parsed with node. Any failure
# here => log and exit 0 (never error-loop).
RAW="$(claude_creds)"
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

REMAINING_MS=""
if [ -n "$EXPIRES_AT" ]; then
  NOW_MS=$(( $(date +%s) * 1000 ))
  REMAINING_MS=$(( EXPIRES_AT - NOW_MS ))
  if [ "$REMAINING_MS" -gt "$FRESH_THRESHOLD_MS" ]; then
    REMAINING_MIN=$(( REMAINING_MS / 60000 ))
    log "[info] token still fresh (~${REMAINING_MIN} min left), skipping"
    # A valid token IS proof we are logged in — clear any leftover failure state.
    write_state_ok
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
# another `claude` process does, one of the two burns a dead refresh token and
# Anthropic kills the whole session — that is the recurring "run /login" logout.
#
# The old guard was `pgrep -x claude`, which ALSO matched the ~20 processes the
# Claude desktop app runs from its bundled copy at
#   ~/Library/Application Support/Claude/claude-code/<ver>/claude.app/.../claude
# Those do not maintain this Keychain entry (on 2026-07-30 the token sat expired
# for over an hour while 19 of them were live), so with the app open — which is
# all day — this script skipped EVERY cycle and the token was never renewed.
# Count only standalone CLI processes, which are the ones that really do own it.
count_standalone_claude() {
  local pid pcomm n=0
  for pid in $(pgrep -x claude 2>/dev/null); do
    pcomm="$(ps -p "$pid" -o comm= 2>/dev/null || true)"
    case "$pcomm" in
      *"/Application Support/Claude/claude-code/"*) continue ;;  # desktop app's bundled CLI
      "") continue ;;
    esac
    n=$((n + 1))
  done
  printf '%s' "$n"
}

STANDALONE_CLAUDE="$(count_standalone_claude)"
if [ "$STANDALONE_CLAUDE" -gt 0 ]; then
  # Deferring is right while the token still has room: a real CLI session will
  # renew it long before it dies. But if it is nearly dead and that session
  # STILL has not renewed it (an idle terminal left open), nobody is coming —
  # refresh anyway rather than let the dashboard go dark again.
  if [ -z "$REMAINING_MS" ]; then
    # No readable expiry at all means the stored credentials are broken, not
    # merely old — and a running CLI is no more able to renew them than we are.
    # Deferring here defers forever: on 2026-08-06 this branch skipped every run
    # from 02:17Z onward, so the script also stopped refreshing
    # claude-auth-state.json and the dashboard kept insisting the sign-in was
    # fine while it served frozen numbers. Fall through and diagnose instead.
    log "[warn] $STANDALONE_CLAUDE standalone claude CLI process(es) up, but the stored credentials carry no readable expiry — not deferring to them"
  elif [ "$REMAINING_MS" -lt "$LAST_RESORT_MS" ]; then
    log "[warn] $STANDALONE_CLAUDE standalone claude CLI process(es) up but token has only $(( REMAINING_MS / 60000 )) min left — refreshing anyway"
  else
    # Publish the sign-in state before deferring. Reaching this branch means the
    # Keychain read succeeded AND the token has real life left — that is positive
    # proof the login is alive, and it costs nothing to say so. Exiting silently
    # instead is how a stale "authenticated":null from an earlier failed run sat on
    # disk for hours, still telling the dashboard the login was unreadable long
    # after it had become readable again.
    write_state_ok
    log "[info] $STANDALONE_CLAUDE standalone claude CLI process(es) running — they own the refresh; skipping"
    exit 0
  fi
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
  # Reap the watcher so the shell doesn't print a "Terminated: 15" job notice
  # into the launchd log — that noise makes real problems harder to spot.
  wait "$watcher_pid" 2>/dev/null || true
  return "$rc"
}

# Re-read expiresAt from the Keychain so we can prove the refresh actually
# landed. Exit code 0 from the CLI is not proof: it can answer a prompt happily
# using a token it never renewed.
read_expires_at() {
  local raw
  raw="$(claude_creds)"
  [ -z "$raw" ] && return 0
  [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ] && return 0
  printf '%s' "$raw" | "$NODE_BIN" -e '
    let s = "";
    process.stdin.on("data", d => s += d);
    process.stdin.on("end", () => {
      try {
        const v = JSON.parse(s)?.claudeAiOauth?.expiresAt;
        if (typeof v === "number" && Number.isFinite(v) && v > 0) process.stdout.write(String(v));
      } catch { /* print nothing on parse failure */ }
    });
  ' 2>/dev/null || true
}

# How long the REFRESH token itself has left, in days. This is the number that
# decides whether Anthony ever has to sign in by hand again: the access token is
# renewable for as long as the refresh token lives (30 days when freshly issued),
# and if that horizon slides forward on every renewal the chain never ends.
# Logging it on each successful refresh answers that empirically — one reading
# proves nothing, a week of them proves it either way.
refresh_days_left() {
  local raw
  raw="$(claude_creds)"
  [ -z "$raw" ] && return 0
  [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ] && return 0
  printf '%s' "$raw" | "$NODE_BIN" -e '
    let s = "";
    process.stdin.on("data", d => s += d);
    process.stdin.on("end", () => {
      try {
        const v = JSON.parse(s)?.claudeAiOauth?.refreshTokenExpiresAt;
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          process.stdout.write(((v - Date.now()) / 86400000).toFixed(1));
        }
      } catch { /* print nothing on parse failure */ }
    });
  ' 2>/dev/null || true
}

# A refresh token that is gone or already spent cannot be renewed by anything
# this script does — only a human signing in fixes it. Detect that shape up
# front so the log says "needs a sign-in" instead of logging "will retry next
# cycle" once an hour forever, which is what it did for 20 hours on 2026-08-05.
HAS_REFRESH_TOKEN="yes"
if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then
  HAS_REFRESH_TOKEN="$(printf '%s' "$RAW" | "$NODE_BIN" -e '
    let s = "";
    process.stdin.on("data", d => s += d);
    process.stdin.on("end", () => {
      try {
        const o = JSON.parse(s)?.claudeAiOauth;
        // "absent" is a different world from "no": there is no stored login here to
        // have expired, so nobody should be told to sign in again.
        if (!o) return process.stdout.write("absent");
        const t = o.refreshToken;
        process.stdout.write(typeof t === "string" && t.length > 0 ? "yes" : "no");
      } catch { process.stdout.write("yes"); }
    });
  ' 2>/dev/null || printf 'yes')"
fi
if [ "$HAS_REFRESH_TOKEN" = "absent" ]; then
  # Claude Code 2.1.223's native install keeps the account login somewhere this script
  # cannot read; the entry that remains holds only MCP server tokens. Nothing here is
  # broken and nothing can be refreshed, so say so once per run and stop — the dashboard
  # reads the snapshot Claude Code writes on every prompt instead.
  log "[info] Keychain entry '$KEYCHAIN_SERVICE' holds no Claude login (MCP tokens only) — nothing to refresh; the dashboard uses the statusline snapshot"
  write_state_unknown "Claude Code does not store its login where this app can read it"
  exit 0
fi
if [ "$HAS_REFRESH_TOKEN" = "no" ]; then
  # NOT an expired sign-in. Since 2026-08-30 the readable entry carries an access
  # token with no refreshToken beside it, while the CLI itself signs in and runs
  # normally (verified 2026-08-31: the Watchman's own probe returned OK, exit 0).
  # Nothing here can be renewed, and calling it "expired" sent Anthony hunting a
  # sign-in that was never broken. Treat it like the "absent" case above: say so
  # plainly, and let the dashboard use the snapshot Claude Code writes itself.
  log "[info] the readable Claude credentials carry no refresh token, so there is nothing this script can renew; the dashboard uses the statusline snapshot"
  write_state_unknown "Claude Code does not keep a refreshable login where this app can read it"
  exit 0
fi

# --strict-mcp-config with an empty server list: this is a token renewal, not a
# work session, so it has no business starting Anthony's ~15 MCP servers. Some
# of them need an interactive OAuth this context cannot do, and a server that
# never comes up is what pushed earlier runs into the timeout — the one thing
# that must not happen here. `--bare` would be the obvious way to strip the
# session down, but it is the wrong tool: it never reads the Keychain at all,
# so it cannot renew anything ("Not logged in · Please run /login", verified
# 2026-08-05).
#
# Output goes to a scratch file rather than /dev/null so a failure can say WHY.
# Sending it to /dev/null is why "claude CLI exited 1" appeared dozens of times
# across 2026-08-03/04 with no way to tell what went wrong.
CLI_OUTPUT="$DATA_DIR/.claude-refresh-output"
rm -f "$CLI_OUTPUT" 2>/dev/null || true

# Log the tail of that output, redacted and truncated. The CLI prints model text
# and error strings here, never credentials — but this file is committed to a
# GitHub repo, so anything token-shaped is masked before it can be written.
log_cli_output() {
  [ -f "$CLI_OUTPUT" ] || return 0
  local snippet
  snippet="$(tail -c 400 "$CLI_OUTPUT" 2>/dev/null | tr '\n' ' ' \
    | sed -E 's/sk-ant-[A-Za-z0-9_-]*/[redacted]/g; s/[A-Za-z0-9_-]{40,}/[redacted]/g' \
    | cut -c1-300)"
  [ -n "$snippet" ] && log "[warn]   CLI said: $snippet"
  return 0
}

if run_with_timeout "$REFRESH_TIMEOUT_SECS" "$CLAUDE_BIN" -p "ok" --model haiku \
    --strict-mcp-config --mcp-config '{"mcpServers":{}}' >"$CLI_OUTPUT" 2>&1; then
  NEW_EXPIRES_AT="$(read_expires_at)"
  if [ -n "$NEW_EXPIRES_AT" ] && [ -n "$EXPIRES_AT" ] && [ "$NEW_EXPIRES_AT" -gt "$EXPIRES_AT" ]; then
    NEW_REMAINING_MIN=$(( (NEW_EXPIRES_AT - $(date +%s) * 1000) / 60000 ))
    REFRESH_DAYS="$(refresh_days_left)"
    if [ -n "$REFRESH_DAYS" ]; then
      log "[info] refresh completed and verified (token now good for ~${NEW_REMAINING_MIN} min; sign-in valid another ${REFRESH_DAYS} days)"
    else
      log "[info] refresh completed and verified (token now good for ~${NEW_REMAINING_MIN} min)"
    fi
    write_state_ok
  elif [ -n "$NEW_EXPIRES_AT" ]; then
    # CLI succeeded but the stored token did not move. Harmless if it still has
    # life left; worth a loud line if it does not, because that is the shape of
    # a refresh that silently is not happening.
    NEW_REMAINING_MS=$(( NEW_EXPIRES_AT - $(date +%s) * 1000 ))
    if [ "$NEW_REMAINING_MS" -gt 0 ]; then
      log "[info] claude CLI exited 0; stored token unchanged but still valid (~$(( NEW_REMAINING_MS / 60000 )) min left)"
      write_state_ok
    else
      log "[warn] claude CLI exited 0 but the stored token is still expired — login likely needs 'claude' + /login"
      write_state_failed "Claude Code login needs renewing — open Terminal and run claude, then /login"
    fi
  else
    log "[info] refresh completed (claude CLI exited 0; could not re-read Keychain to verify)"
    write_state_ok
  fi
else
  rc=$?
  if [ "$rc" -eq 124 ]; then
    log "[warn] refresh timed out after ${REFRESH_TIMEOUT_SECS}s"
    write_state_failed "Refresh timed out"
  else
    log "[warn] claude CLI exited $rc during refresh (token may still be renewed; will retry next cycle)"
  fi
  log_cli_output
  [ "$rc" -eq 124 ] || write_state_failed "OAuth session expired and could not be refreshed"
fi

rm -f "$CLI_OUTPUT" 2>/dev/null || true
exit 0
