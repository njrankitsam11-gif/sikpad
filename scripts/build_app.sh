#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT/dist/SikPad.app"
CONTENTS="$APP_DIR/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
APP_RES="$RESOURCES/app"

rm -rf "$ROOT/dist/PocketPad.app" "$APP_DIR"
mkdir -p "$MACOS" "$APP_RES/native"

# Compile input bridge & menu bar app
swiftc -O "$ROOT/native/mac_input_bridge.swift" -o "$APP_RES/native/mac_input_bridge"
swiftc -O "$ROOT/native/SikPadMenuBar.swift" -o "$MACOS/SikPad"

# Copy server, web UI, and SDKs
cp "$ROOT/server.mjs" "$ROOT/package.json" "$APP_RES/"
cp -R "$ROOT/lib" "$ROOT/public" "$ROOT/sdk" "$ROOT/examples" "$APP_RES/"

cat > "$CONTENTS/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>SikPad</string>
  <key>CFBundleDisplayName</key>
  <string>SikPad</string>
  <key>CFBundleIdentifier</key>
  <string>com.sikpad.host</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleExecutable</key>
  <string>SikPad</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
PLIST

echo "Built $APP_DIR"
