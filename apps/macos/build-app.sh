#!/usr/bin/env bash
# Lightweight macOS thin-shell bundler for Batolin.app (+ optional compressed .dmg), aligned with
# decision record 0060 and specification 4.13.
# Packages ONLY the native Swift AppKit + WKWebView shell and AppIcon.icns.
# Does NOT embed Node or `@fluxvita/batolin`: at runtime Batolin.app runs
# `<data directory>/bin/batolin ui --app`.

set -euo pipefail

MACOS_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$MACOS_DIR/../.." && pwd)"
DIST_DIR="$MACOS_DIR/dist"
APP_DIR="$DIST_DIR/Batolin.app"
BIN_DIR="$APP_DIR/Contents/MacOS"
RES_DIR="$APP_DIR/Contents/Resources"

BUILD_DMG=0
BUILD_CONFIG="release"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dmg)
      BUILD_DMG=1
      shift
      ;;
    --debug)
      BUILD_CONFIG="debug"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

ARCH="$(uname -m)"
VERSION="$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version)' "$REPO_ROOT/packages/local/package.json")"
SIGN_ID="${CODESIGN_IDENTITY:--}"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/batolin-macos-build.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "==> Building Batolin.app v${VERSION} (${ARCH}, ${BUILD_CONFIG}, 0060 thin shell)"
(cd "$MACOS_DIR" && swift build -c "$BUILD_CONFIG" --product Batolin)
BIN_PATH="$(cd "$MACOS_DIR" && swift build -c "$BUILD_CONFIG" --show-bin-path)"
SWIFT_BIN="$BIN_PATH/Batolin"

rm -rf "$APP_DIR"
mkdir -p "$BIN_DIR" "$RES_DIR"
cp "$SWIFT_BIN" "$BIN_DIR/Batolin"
chmod 0755 "$BIN_DIR/Batolin"

# Generate vector AppIcon.icns via build-time helper (keeps Batolin.app free of CLI arguments)
echo "==> Generating AppIcon.icns..."
ICON_SVG="$MACOS_DIR/Resources/AppIcon.svg"
if [[ -f "$ICON_SVG" ]]; then
  cp "$ICON_SVG" "$RES_DIR/AppIcon.svg"
  mkdir -p "$TMP_DIR/svg-render"
  sed 's/ clip-path="url(#sq)"//g' "$ICON_SVG" > "$TMP_DIR/svg-render/AppIconFullBleed.svg"
  qlmanage -t -s 1024 -o "$TMP_DIR/svg-render" "$TMP_DIR/svg-render/AppIconFullBleed.svg" >/dev/null 2>&1
  RAW_ICON_PNG="$TMP_DIR/svg-render/AppIconFullBleed.svg.png"
  (cd "$MACOS_DIR" && swift run BatolinIconGen --export-iconset "$TMP_DIR/AppIcon.iconset" --source-png "$RAW_ICON_PNG")
else
  (cd "$MACOS_DIR" && swift run BatolinIconGen --export-iconset "$TMP_DIR/AppIcon.iconset")
fi
iconutil -c icns "$TMP_DIR/AppIcon.iconset" -o "$RES_DIR/AppIcon.icns"

# Write Info.plist (no URL schemes, no scripting definitions)
cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Batolin</string>
  <key>CFBundleDisplayName</key>
  <string>Batolin</string>
  <key>CFBundleIdentifier</key>
  <string>com.fluxvita.batolin.desktop</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleExecutable</key>
  <string>Batolin</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

echo "==> Code signing bundle (identity: ${SIGN_ID})..."
codesign --force --deep --sign "$SIGN_ID" "$APP_DIR"
codesign --verify --deep --strict "$APP_DIR"

du -sh "$APP_DIR" "$BIN_DIR/Batolin"

if [[ "$BUILD_DMG" -eq 1 ]]; then
  DMG_PATH="$DIST_DIR/Batolin-${VERSION}-macos-${ARCH}.dmg"
  echo "==> Creating compressed disk image: $DMG_PATH"
  mkdir -p "$TMP_DIR/dmg-stage"
  cp -R "$APP_DIR" "$TMP_DIR/dmg-stage/Batolin.app"
  ln -s /Applications "$TMP_DIR/dmg-stage/Applications"
  rm -f "$DMG_PATH"
  hdiutil create -volname "Batolin" -srcfolder "$TMP_DIR/dmg-stage" -ov -format UDZO "$DMG_PATH" >/dev/null
  ls -lh "$DMG_PATH"
fi
