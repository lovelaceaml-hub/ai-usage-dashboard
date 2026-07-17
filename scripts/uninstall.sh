#!/bin/bash
# uninstall.sh — remove the AI Usage LaunchAgents and app.
# Leaves the project folder, collected data (data/), and Keychain items intact.
set -uo pipefail

GUI_DOMAIN="gui/$(id -u)"
AGENTS_DIR="$HOME/Library/LaunchAgents"

for LABEL in com.anthony.ai-usage-collector com.anthony.ai-usage-app com.anthony.ai-usage-claude-refresh; do
  launchctl bootout "$GUI_DOMAIN/$LABEL" 2>/dev/null && echo "Stopped $LABEL"
  rm -f "$AGENTS_DIR/$LABEL.plist" && echo "Removed $LABEL.plist"
done

pkill -x AIUsageMenuBar 2>/dev/null && echo "Quit the AI Usage app"

for APP in "/Applications/AI Usage.app" "$HOME/Applications/AI Usage.app"; do
  if [ -d "$APP" ]; then
    rm -rf "$APP" && echo "Removed $APP"
  fi
done

echo "Done. Data in the project folder and Keychain secrets were kept."
