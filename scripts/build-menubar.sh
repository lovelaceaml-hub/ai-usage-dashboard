#!/usr/bin/env bash
#
# Builds the AI Usage menu-bar app with SwiftPM (Command Line Tools only — no
# Xcode/xcodebuild) and assembles a signed .app bundle under build/.
#
# Usage: scripts/build-menubar.sh
set -euo pipefail

# Resolve repo root regardless of where the script is invoked from.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MENUBAR_DIR="${REPO_ROOT}/menubar"
BUILD_DIR="${REPO_ROOT}/build"
APP_NAME="AI Usage"
APP_PATH="${BUILD_DIR}/${APP_NAME}.app"

# Command Line Tools have no default SDKROOT; point SwiftPM at the macOS SDK so
# the build works without Xcode selected.
if [ -z "${SDKROOT:-}" ]; then
  export SDKROOT="$(xcrun --show-sdk-path)"
fi

echo "==> Building release binary (SwiftPM)"
cd "${MENUBAR_DIR}"
SWIFT_BUILD_DIR="/tmp/swift-build-ai-usage-${USER:-anthony}"
rm -rf "${SWIFT_BUILD_DIR}"
swift build -c release --jobs "${AI_USAGE_BUILD_JOBS:-2}" --arch "${AI_USAGE_ARCH:-$(uname -m)}" --build-path "${SWIFT_BUILD_DIR}"

BIN_PATH="$(swift build -c release --jobs "${AI_USAGE_BUILD_JOBS:-2}" --arch "${AI_USAGE_ARCH:-$(uname -m)}" --build-path "${SWIFT_BUILD_DIR}" --show-bin-path)/AIUsageMenuBar"
if [ ! -f "${BIN_PATH}" ]; then
  echo "ERROR: built binary not found at ${BIN_PATH}" >&2
  exit 1
fi

echo "==> Assembling app bundle"
# Idempotent: start from a clean bundle every time.
rm -rf "${APP_PATH}"
mkdir -p "${APP_PATH}/Contents/MacOS"
mkdir -p "${APP_PATH}/Contents/Resources"

cp "${BIN_PATH}" "${APP_PATH}/Contents/MacOS/AIUsageMenuBar"

cat > "${APP_PATH}/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>
    <string>AI Usage</string>
    <key>CFBundleDisplayName</key>
    <string>AI Usage</string>
    <key>CFBundleIdentifier</key>
    <string>com.anthony.ai-usage-menubar</string>
    <key>CFBundleExecutable</key>
    <string>AIUsageMenuBar</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>0.1.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
    <key>LSUIElement</key>
    <true/>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
</dict>
</plist>
PLIST

echo "==> Ad-hoc codesigning bundle"
# Ad-hoc signature keeps a stable TCC identity across rebuilds.
codesign --force --deep -s - "${APP_PATH}"

echo ""
echo "Built: ${APP_PATH}"
