# Sourced by run-collector.sh, install.sh and refresh-claude-auth.sh. launchd has
# no PATH or nvm, so each of them has to find Node itself.
#
# find_node sets NODE_BIN to the newest nvm Node that meets the project's floor
# (package.json engines), else to the Node on PATH if that one meets it. Returns
# 1 with NODE_BIN empty when neither does.

NODE_FLOOR_MAJOR=22
NODE_FLOOR_MINOR=13

node_meets_floor() {
  local version major minor
  version="$("$1" --version 2>/dev/null || true)"
  version="${version#v}"
  major="${version%%.*}"
  minor="${version#*.}"
  minor="${minor%%.*}"
  case "$major" in ''|*[!0-9]*) return 1 ;; esac
  case "$minor" in ''|*[!0-9]*) return 1 ;; esac
  [ "$major" -gt "$NODE_FLOOR_MAJOR" ] && return 0
  [ "$major" -eq "$NODE_FLOOR_MAJOR" ] && [ "$minor" -ge "$NODE_FLOOR_MINOR" ]
}

find_node() {
  local candidate
  NODE_BIN=""
  while IFS= read -r candidate; do
    if [ -x "$candidate" ] && node_meets_floor "$candidate"; then
      NODE_BIN="$candidate"
      return 0
    fi
  done < <(ls -d "$HOME/.nvm/versions/node"/*/bin/node 2>/dev/null | sort -rV || true)
  candidate="$(command -v node 2>/dev/null || true)"
  if [ -n "$candidate" ] && [ -x "$candidate" ] && node_meets_floor "$candidate"; then
    NODE_BIN="$candidate"
    return 0
  fi
  return 1
}
