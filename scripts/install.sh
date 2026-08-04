#!/bin/bash
# install.sh — set up AI Usage as a real, always-on app.
#
# Idempotent: safe to re-run any time (after a rebuild, a Node upgrade, or if
# something looks stuck). It will:
#   1. Build the menu bar / dashboard app
#   2. Copy it to /Applications (or ~/Applications if that fails)
#   3. Install three LaunchAgents:
#        com.anthony.ai-usage-collector       — keeps the data collector running 24/7
#        com.anthony.ai-usage-app             — opens the app at login
#        com.anthony.ai-usage-claude-refresh  — refreshes the Claude token every 4h
#   4. Start both and verify they are alive
#   5. If the iPhone Scriptable iCloud folder exists, copy the widget there
set -euo pipefail

PROJECT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS_DIR="$HOME/Library/LaunchAgents"
GUI_DOMAIN="gui/$(id -u)"
COLLECTOR_LABEL="com.anthony.ai-usage-collector"
APP_LABEL="com.anthony.ai-usage-app"
CLAUDE_REFRESH_LABEL="com.anthony.ai-usage-claude-refresh"

log() { printf '\033[1m[install]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[install] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# --- 1. Resolve an absolute node path (launchd has no PATH/nvm) -------------
NODE_BIN=""
if [ -x /usr/local/bin/node ]; then
  NODE_BIN="/usr/local/bin/node"
elif [ -d "$HOME/.nvm/versions/node" ]; then
  NODE_BIN="$(ls -d "$HOME/.nvm/versions/node"/*/bin/node 2>/dev/null | sort -V | tail -1 || true)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node || true)"
fi
[ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ] || fail "Could not find node. Install Node.js, then re-run."
log "Using node: $NODE_BIN ($("$NODE_BIN" --version))"

# --- 2. Build the app --------------------------------------------------------
log "Building the app…"
"$PROJECT/scripts/build-menubar.sh" >/dev/null
[ -d "$PROJECT/build/AI Usage.app" ] || fail "Build did not produce build/AI Usage.app"

# --- 3. Copy to /Applications ------------------------------------------------
APP_DEST="/Applications/AI Usage.app"
# Quit any running copy first so the binary isn't busy while we replace it.
pkill -x AIUsageMenuBar 2>/dev/null || true
sleep 1
if ditto "$PROJECT/build/AI Usage.app" "$APP_DEST" 2>/dev/null; then
  log "Installed to $APP_DEST"
else
  APP_DEST="$HOME/Applications/AI Usage.app"
  mkdir -p "$HOME/Applications"
  ditto "$PROJECT/build/AI Usage.app" "$APP_DEST"
  log "Installed to $APP_DEST (no permission for /Applications)"
fi
APP_BINARY="$APP_DEST/Contents/MacOS/AIUsageMenuBar"

# Register the bundle with LaunchServices. REQUIRED, not cosmetic: `ditto`
# copies the bundle without telling LaunchServices it exists, and the
# LaunchAgent below starts the executable inside it directly rather than going
# through `open`. An unregistered bundle cannot get notification permission —
# requestAuthorization fails outright with "Notifications are not allowed for
# this application", and every reset ping is silently dropped. Registering here
# is what makes "AI Usage" appear in System Settings › Notifications.
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f "$APP_DEST" && log "Registered $APP_DEST with LaunchServices"
else
  log "WARNING: lsregister not found — notifications may not be permitted"
fi

# --- 4. Render LaunchAgent plists -------------------------------------------
mkdir -p "$AGENTS_DIR" "$PROJECT/data"
render() { # template dest
  sed -e "s|__NODE__|$NODE_BIN|g" \
      -e "s|__PROJECT__|$PROJECT|g" \
      -e "s|__APP_BINARY__|$APP_BINARY|g" \
      "$1" > "$2"
}
render "$PROJECT/scripts/launchd/$COLLECTOR_LABEL.plist.template"      "$AGENTS_DIR/$COLLECTOR_LABEL.plist"
render "$PROJECT/scripts/launchd/$APP_LABEL.plist.template"            "$AGENTS_DIR/$APP_LABEL.plist"
render "$PROJECT/scripts/launchd/$CLAUDE_REFRESH_LABEL.plist.template" "$AGENTS_DIR/$CLAUDE_REFRESH_LABEL.plist"
plutil -lint "$AGENTS_DIR/$COLLECTOR_LABEL.plist" >/dev/null
plutil -lint "$AGENTS_DIR/$APP_LABEL.plist" >/dev/null
plutil -lint "$AGENTS_DIR/$CLAUDE_REFRESH_LABEL.plist" >/dev/null
# The refresh script must be executable (launchd runs it directly).
chmod +x "$PROJECT/scripts/refresh-claude-auth.sh"

# --- 5. Stop stray manually-started collectors (they hold port 8990) --------
launchctl bootout "$GUI_DOMAIN/$COLLECTOR_LABEL" 2>/dev/null || true
launchctl bootout "$GUI_DOMAIN/$APP_LABEL" 2>/dev/null || true
launchctl bootout "$GUI_DOMAIN/$CLAUDE_REFRESH_LABEL" 2>/dev/null || true
STRAYS="$(pgrep -f 'collector/main\.js' || true)"
if [ -n "$STRAYS" ]; then
  log "Stopping manually-started collector (pid $STRAYS)…"
  kill $STRAYS 2>/dev/null || true
  sleep 2
fi

# --- 6. Load and start both agents -------------------------------------------
launchctl bootstrap "$GUI_DOMAIN" "$AGENTS_DIR/$COLLECTOR_LABEL.plist"
launchctl bootstrap "$GUI_DOMAIN" "$AGENTS_DIR/$APP_LABEL.plist"
launchctl bootstrap "$GUI_DOMAIN" "$AGENTS_DIR/$CLAUDE_REFRESH_LABEL.plist"
launchctl kickstart "$GUI_DOMAIN/$COLLECTOR_LABEL" 2>/dev/null || true
launchctl kickstart "$GUI_DOMAIN/$APP_LABEL" 2>/dev/null || true
# The refresh agent's own skip-if-fresh guard makes RunAtLoad cheap; no kickstart needed here.

# --- 7. Verify ----------------------------------------------------------------
log "Verifying…"
ok_status=""
# A first launch may apply an index to an existing local history database before
# the collector can answer. Later launches are normally much faster, but keep
# the verification window long enough for that one-time local migration.
VERIFY_TIMEOUT_SEC=120
for i in $(seq 1 "$VERIFY_TIMEOUT_SEC"); do
  if curl -sf --max-time 2 http://127.0.0.1:8990/api/status >/dev/null 2>&1; then ok_status=yes; break; fi
  sleep 1
done
[ -n "$ok_status" ] || fail "Collector did not answer on http://127.0.0.1:8990 within ${VERIFY_TIMEOUT_SEC}s. Check $PROJECT/data/launchd-collector.log"

if [ -f "$PROJECT/data/status.json" ]; then
  AGE=$(( $(date +%s) - $(stat -f %m "$PROJECT/data/status.json") ))
  log "status.json is ${AGE}s old"
else
  fail "data/status.json was not written"
fi

pgrep -x AIUsageMenuBar >/dev/null || fail "The AI Usage app is not running. Check $PROJECT/data/launchd-app.log"

# --- 8. iPhone widget delivery (only if Scriptable's iCloud folder exists) ---
SCRIPTABLE_DIR="$HOME/Library/Mobile Documents/iCloud~dk~simonbs~Scriptable/Documents"
if [ -d "$SCRIPTABLE_DIR" ] && [ -f "$PROJECT/phone/ai-usage-widget.js" ]; then
  cp "$PROJECT/phone/ai-usage-widget.js" "$SCRIPTABLE_DIR/AI Usage.js"
  if [ -f "$PROJECT/phone/ai-usage-config.local.json" ]; then
    cp "$PROJECT/phone/ai-usage-config.local.json" "$SCRIPTABLE_DIR/ai-usage-config.json"
  fi
  log "iPhone widget copied to Scriptable's iCloud folder (it will sync to the phone)."
else
  log "Scriptable iCloud folder not found — iPhone widget must be pasted once (see docs/SETUP-GUIDE.md)."
fi

log "Done. Collector is running, app is in the menu bar, and both restart automatically."
