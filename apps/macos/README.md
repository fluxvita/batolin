# Batolin for macOS (`Batolin.app`)

Self-contained native macOS desktop shell (**Swift AppKit + `WKWebView`**) sharing the single web UI codebase (`packages/local/src/ui/page/` + `host-bridge.js`) and embedding a standalone Node 24 + `@fluxvita/batolin` runtime inside `Batolin.app/Contents/Resources/runtime/`.

## Build & Package

```sh
# Build self-contained Batolin.app + compressed DMG and launch
./apps/macos/build-app.sh --dmg --launch

# Fast Swift-only incremental rebuild (reuses already packed runtime)
./apps/macos/build-app.sh --skip-js-build --launch

# Force testing the embedded standalone Batolin runtime (ignores external :4701 workbench)
./apps/macos/build-app.sh --skip-js-build --launch --bundled
```

Artifacts are written to `apps/macos/dist/` (git-ignored):
- `apps/macos/dist/Batolin.app`
- `apps/macos/dist/Batolin-<version>-macos-arm64.dmg`

## Developer ID Signing & Notarization

By default `build-app.sh` applies an ad-hoc signature (`-`) so Apple Silicon executes the thinned `arm64` Mach-O binaries cleanly. For public distribution (unlocking native `UNUserNotificationCenter` banners without fallback and Gatekeeper approval):

```sh
CODESIGN_IDENTITY="Developer ID Application: <Org> (<TEAMID>)" ./apps/macos/build-app.sh --dmg
xcrun notarytool submit apps/macos/dist/Batolin-*-macos-arm64.dmg --keychain-profile "<profile>" --wait
xcrun stapler staple apps/macos/dist/Batolin-*-macos-arm64.dmg
```

## Architecture & Shared Frontend Boundary

- **Shared Web UI (`packages/local/src/ui/page/`)**: One UI source serves both `batolin ui` in browsers and `Batolin.app` on desktop.
- **Thin Host Adapter (`packages/local/src/ui/page/host-bridge.js`)**: Detects `"web" | "desktop" | "overlay"` surfaces, stamps `document.documentElement.dataset.batolinSurface`, and pushes deduplicated structured badge/notification/clipboard/quiet-mode messages over `window.webkit.messageHandlers.batolinDesktop` (kept separate from `batolinOverlay` so `overlay.js` never conflates the workspace window with the floating deck).
- **Single Menu Bar Dot + Dual Native Surfaces**:
  - Left-click Menu Bar dot or press `⌥B`: Toggle non-activating top-center Liquid Glass floating deck (`/overlay`).
  - Right-click Menu Bar dot: Desktop control menu.
  - Press `⌘⇧B`: Toggle fused-titlebar main workspace window (`⌘W` hides to Menu Bar resident; `⌘Q` quits and terminates any child runtime synchronously with zero orphans).
- **Hybrid Runtime Boot (`BundledRuntimeManager.swift`)**:
  - In `Auto` mode (default), connects to an active local workbench (`:4701`) when present, and otherwise boots the embedded `Contents/Resources/runtime/bin/node` + `@fluxvita/batolin` runtime directly with zero external Node/npm requirement.
