#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="/tmp/BatolinOverlay.app"
BIN_DIR="$APP_DIR/Contents/MacOS"
PORT="${PORT:-4700}"

mkdir -p "$BIN_DIR"

cat > "$APP_DIR/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>BatolinOverlay</string>
  <key>CFBundleIdentifier</key>
  <string>com.fluxvita.batolin.overlay</string>
  <key>CFBundleVersion</key>
  <string>0.1.0</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleExecutable</key>
  <string>BatolinOverlay</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

echo "Compiling BatolinOverlay.swift..."
swiftc -O -parse-as-library \
  -framework AppKit \
  -framework WebKit \
  -framework Carbon \
  "$DIR/BatolinOverlay.swift" \
  -o "$BIN_DIR/BatolinOverlay"

pkill -f "/tmp/BatolinOverlay.app/Contents/MacOS/BatolinOverlay" 2>/dev/null || true

echo "Launching BatolinOverlay.app (Menu Bar + ⌥B Global Hotkey, port $PORT)..."
open -n "$APP_DIR" --args --port "$PORT" "$@"
sleep 1
if pgrep -f "/tmp/BatolinOverlay.app/Contents/MacOS/BatolinOverlay" >/dev/null; then
  echo "BatolinOverlay running! Press Option+B (⌥B) anywhere or click the Menu Bar icon."
else
  echo "ERROR: BatolinOverlay did not stay running." >&2
  exit 1
fi
