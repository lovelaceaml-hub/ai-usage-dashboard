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
# Resolve the project folder from this script's own location, so the wrapper
# works wherever the repo lives (2026-11-03 review, #13).
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$PROJECT_DIR/collector/main.js"
