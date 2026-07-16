#!/bin/bash
# run-collector.sh — nvm-resolving wrapper for the collector daemon.
#
# launchd does not source ~/.zshrc or nvm, so Node.js is not on PATH.
# This script finds the newest Node installed via nvm and execs the
# collector with the correct PATH set. Used by the LaunchAgent plist.
set -euo pipefail

NODE_DIR=$(ls -d ~/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1)
if [ -z "$NODE_DIR" ]; then
  echo "ERROR: No Node.js found under ~/.nvm/versions/node/" >&2
  exit 1
fi

export PATH="$NODE_DIR:$PATH"
exec node /Users/anthony/Projects/ai-usage-dashboard/collector/main.js
