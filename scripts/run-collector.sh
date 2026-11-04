#!/bin/bash
# run-collector.sh — nvm-resolving wrapper for the collector daemon.
#
# launchd does not source ~/.zshrc or nvm, so Node.js is not on PATH.
# This script finds the newest suitable Node (scripts/lib/find-node.sh) and
# execs the collector with the correct PATH set.
set -euo pipefail

# Resolve the project folder from this script's own location, so the wrapper
# works wherever the repo lives (2026-11-03 review, #13).
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# shellcheck source=lib/find-node.sh
source "$PROJECT_DIR/scripts/lib/find-node.sh"
if ! find_node; then
  echo "ERROR: No Node.js ${NODE_FLOOR_MAJOR}.${NODE_FLOOR_MINOR} or newer found under ~/.nvm/versions/node/ or on PATH" >&2
  exit 1
fi

export PATH="$(dirname "$NODE_BIN"):$PATH"
exec node "$PROJECT_DIR/collector/main.js"
