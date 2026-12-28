#!/usr/bin/env bash
# Self-contained macOS desktop bundler for Batolin.app (+ optional compressed .dmg).
# Embeds:
#   1. Native Swift AppKit + WKWebView shell (`Contents/MacOS/Batolin`)
#   2. Vector multi-resolution `AppIcon.icns` (`Contents/Resources/AppIcon.icns`)
#   3. Standalone single-arch Node 24 runtime (`Contents/Resources/runtime/bin/node`)
#   4. Offline-installed `@fluxvita/batolin` + `@fluxvita/batolin-protocol` + shared Web UI

set -euo pipefail

MACOS_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$MACOS_DIR/../.." && pwd)"
DIST_DIR="$MACOS_DIR/dist"
APP_DIR="$DIST_DIR/Batolin.app"
BIN_DIR="$APP_DIR/Contents/MacOS"
RES_DIR="$APP_DIR/Contents/Resources"
RUNTIME_DIR="$RES_DIR/runtime"
LOG_FILE="/tmp/batolin-desktop.log"

BUILD_DMG=0
LAUNCH_AFTER=0
SKIP_JS_BUILD=0
LAUNCH_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dmg)
      BUILD_DMG=1
      shift
      ;;
    --launch)
      LAUNCH_AFTER=1
      shift
      ;;
    --skip-js-build)
      SKIP_JS_BUILD=1
      shift
      ;;
    --bundled|--minimized)
      LAUNCH_ARGS+=("$1")
      shift
      ;;
    --port|--url)
      LAUNCH_ARGS+=("$1" "${2:-}")
      shift 2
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

echo "==> Packaging Batolin.app v${VERSION} (${ARCH})"
mkdir -p "$BIN_DIR" "$RES_DIR"

# 1. Build monorepo packages & offline-install runtime into Contents/Resources/runtime
if [[ "$SKIP_JS_BUILD" -eq 0 || ! -x "$RUNTIME_DIR/bin/node" ]]; then
  echo "==> Building @fluxvita/batolin-protocol and @fluxvita/batolin..."
  (cd "$REPO_ROOT" && pnpm build)

  rm -rf "$RUNTIME_DIR"
  mkdir -p "$RUNTIME_DIR/bin" "$TMP_DIR/packs" "$TMP_DIR/cache" "$TMP_DIR/home"
  : > "$TMP_DIR/npmrc"
  : > "$TMP_DIR/npmrc-global"

  echo "==> Packing workspace tarballs..."
  (cd "$REPO_ROOT/packages/protocol" && pnpm pack --pack-destination "$TMP_DIR/packs" >/dev/null)
  (cd "$REPO_ROOT/packages/local" && pnpm pack --pack-destination "$TMP_DIR/packs" >/dev/null)

  echo "==> Installing offline runtime into Batolin.app/Contents/Resources/runtime..."
  HOME="$TMP_DIR/home" \
  npm_config_userconfig="$TMP_DIR/npmrc" \
  npm_config_globalconfig="$TMP_DIR/npmrc-global" \
  npm_config_cache="$TMP_DIR/cache" \
  npm_config_update_notifier="false" \
  npm install --global --offline --no-audit --no-fund --prefix "$RUNTIME_DIR" "$TMP_DIR"/packs/*.tgz >/dev/null

  # Resolve a standalone Node >= 24 binary (no external Homebrew dylibs)
  NODE_SRC=""
  for candidate in \
    "${NODE_BINARY:-}" \
    "$(command -v node || true)" \
    "/usr/local/bin/node"
  do
    [[ -n "$candidate" && -x "$candidate" ]] || continue
    real_node="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$candidate")"
    major="$("$real_node" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    if [[ "$major" -lt 24 ]]; then
      continue
    fi
    if otool -L "$real_node" | tail -n +2 | awk '{print $1}' | grep -qvE '^(/System/Library/|/usr/lib/)'; then
      continue
    fi
    NODE_SRC="$real_node"
    break
  done

  if [[ -z "$NODE_SRC" ]]; then
    echo "ERROR: Could not find a standalone Node >= 24 binary without external dylib dependencies." >&2
    echo "Hint: Set NODE_BINARY=/path/to/standalone/node (e.g. from the official nodejs.org macOS pkg/tarball) and re-run." >&2
    exit 1
  fi

  echo "==> Embedding standalone Node 24 binary from: $NODE_SRC"
  if lipo -info "$NODE_SRC" 2>/dev/null | grep -q "Architectures in the fat file"; then
    lipo "$NODE_SRC" -thin "$ARCH" -output "$RUNTIME_DIR/bin/node"
  else
    cp "$NODE_SRC" "$RUNTIME_DIR/bin/node"
  fi
  chmod 0755 "$RUNTIME_DIR/bin/node"

  # Remove npm's default symlinks first so we never clobber dist/cli/main.js through a symlink!
  rm -f "$RUNTIME_DIR/bin/batolin" "$RUNTIME_DIR/bin/btl"
  cat > "$RUNTIME_DIR/bin/batolin" <<'SHIM'
#!/bin/sh
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec "$DIR/node" "$DIR/../lib/node_modules/@fluxvita/batolin/dist/cli/main.js" "$@"
SHIM
  chmod 0755 "$RUNTIME_DIR/bin/batolin"
  cp "$RUNTIME_DIR/bin/batolin" "$RUNTIME_DIR/bin/btl"
  chmod 0755 "$RUNTIME_DIR/bin/btl"
else
  echo "==> Reusing existing bundled runtime (--skip-js-build)"
fi

# 2. Compile native Swift AppKit shell
echo "==> Compiling native Swift AppKit shell..."
swiftc -O -parse-as-library \
  -framework AppKit \
  -framework WebKit \
  -framework Carbon \
  -framework UserNotifications \
  "$MACOS_DIR"/Sources/*.swift \
  -o "$BIN_DIR/Batolin"

# 3. Generate vector AppIcon.icns from canonical Resources/AppIcon.svg
echo "==> Generating AppIcon.icns..."
ICON_SVG="$MACOS_DIR/Resources/AppIcon.svg"
if [[ -f "$ICON_SVG" ]]; then
  cp "$ICON_SVG" "$RES_DIR/AppIcon.svg"
  mkdir -p "$TMP_DIR/svg-render"
  # Render full-bleed (without outer #sq clipPath) so qlmanage never paints white corners
  # inside the 1024x1024 raster; AppIconRenderer then clips cleanly to the macOS squircle.
  sed 's/ clip-path="url(#sq)"//g' "$ICON_SVG" > "$TMP_DIR/svg-render/AppIconFullBleed.svg"
  qlmanage -t -s 1024 -o "$TMP_DIR/svg-render" "$TMP_DIR/svg-render/AppIconFullBleed.svg" >/dev/null 2>&1
  RAW_ICON_PNG="$TMP_DIR/svg-render/AppIconFullBleed.svg.png"
  "$BIN_DIR/Batolin" --export-iconset "$TMP_DIR/AppIcon.iconset" --source-png "$RAW_ICON_PNG"
else
  "$BIN_DIR/Batolin" --export-iconset "$TMP_DIR/AppIcon.iconset"
fi
iconutil -c icns "$TMP_DIR/AppIcon.iconset" -o "$RES_DIR/AppIcon.icns"

# 4. Write Info.plist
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

# 5. Sign embedded Mach-O binaries and bundle (ad-hoc `-` by default, or CODESIGN_IDENTITY)
echo "==> Code signing bundle (identity: ${SIGN_ID})..."
codesign --force --sign "$SIGN_ID" "$RUNTIME_DIR/bin/node"
codesign --force --deep --sign "$SIGN_ID" "$APP_DIR"
codesign --verify --deep --strict "$APP_DIR"

# 6. Zero-dependency standalone smoke test (empty PATH: proves zero reliance on host Node/npm)
BUNDLED_VER="$(env -i HOME="$TMP_DIR/home" PATH="/usr/bin:/bin" "$RUNTIME_DIR/bin/batolin" --version)"
echo "==> Verified standalone runtime (empty PATH): batolin ${BUNDLED_VER}"
du -sh "$APP_DIR" "$BIN_DIR/Batolin" "$RUNTIME_DIR"

# 7. Optional compressed DMG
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

# 8. Optional launch (retires old demo processes so only one Menu Bar dot runs)
if [[ "$LAUNCH_AFTER" -eq 1 ]]; then
  pkill -f "/tmp/BatolinDesktopDemo.app/Contents/MacOS/BatolinDesktopDemo" 2>/dev/null || true
  pkill -f "/tmp/BatolinOverlay.app/Contents/MacOS/BatolinOverlay" 2>/dev/null || true
  pkill -f "$APP_DIR/Contents/MacOS/Batolin" 2>/dev/null || true
  sleep 0.4
  : > "$LOG_FILE"
  echo "==> Launching $APP_DIR (log: $LOG_FILE)..."
  if [[ ${#LAUNCH_ARGS[@]} -gt 0 ]]; then
    open -n "$APP_DIR" --stdout "$LOG_FILE" --stderr "$LOG_FILE" --args "${LAUNCH_ARGS[@]}"
  else
    open -n "$APP_DIR" --stdout "$LOG_FILE" --stderr "$LOG_FILE"
  fi
  sleep 1.5
  APP_PID="$(pgrep -f "$APP_DIR/Contents/MacOS/Batolin" | head -n 1 || true)"
  if [[ -n "$APP_PID" ]]; then
    echo "==> Batolin.app running (PID $APP_PID)."
  else
    echo "ERROR: Batolin.app exited early. Log:" >&2
    cat "$LOG_FILE" >&2
    exit 1
  fi
fi
