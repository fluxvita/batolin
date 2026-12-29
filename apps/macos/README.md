# Batolin for macOS (`Batolin.app`)

Lightweight native macOS thin shell (**Swift AppKit + `WKWebView`**) aligned with decision record **0060** and specification **4.13 ("桌面应用")**.

## v1 Scope & Contract (Decision 0060)

- **Fixed installed launcher only**: Runs `<data directory>/bin/batolin ui --app` (`~/.batolin/bin/batolin` unless `BATOLIN_HOME` is set), carrying no bundled Node and no second copy of `batolin`. If missing, shows install instructions (`npm install -g @fluxvita/batolin` then `batolin start`) and never searches `PATH` or other directories.
- **Unchanged environment & pipe-bound lifecycle**: Inherits the app's environment unchanged (decision 0022), attaches stdin/stdout/stderr pipes with `FD_CLOEXEC` on parent-held descriptors, parses the single stdout JSON line `{"url","version","contract":1}` without logging the one-time token, shows verbatim stderr if the process exits before the handshake, refuses unknown `contract` versions with an explicit upgrade prompt, and keeps stdin open until quit (closing stdin ends the child cleanly on EOF).
- **Single locked origin + no extra entry points**: Locks WebView navigation and bridge calls strictly to the exact `127.0.0.1:<port>/<prefix>/` from that handshake; refuses all other local or remote addresses and downloads. No URL scheme, no AppleScript support, and no command-line arguments in release builds (debug builds accept `--dev-url` only). When `BATOLIN_HOME` points outside `~/.batolin`, the active data directory is displayed persistently in the window.
- **In-memory only & release inspector off**: Uses `WKWebsiteDataStore.nonPersistent()` and disables Web Inspector / developer extras in release builds.
- **Minimal bridge (numbers, booleans, and fixed words only)**: Main frame and exact origin+prefix only. Accepts strictly `badge` counts/booleans, `notify` `{kind, count, urgent}`, `quietMode`, and `windowAction` (`startDrag`, `zoomMain`, `focusMain`, `hideMain`). Any extra key or free-text field drops the entire message. No clipboard writes, no `openExternal`, no `revealFile`.
- **External links via new window only**: User-clicked `https` non-loopback links from the main frame after the page's confirmation open in the default browser via `WKUIDelegate`; script-initiated windows, non-`https` schemes, and downloads are blocked.
- **Focused v1 surface**: Main window (`⌘W` hides to menu bar, `⌘Q` quits and closes child stdin), single menu-bar badge + Dock badge, and lock-screen-safe notifications carrying only event kind and count (decision 0055). Floating deck, global shortcuts, and file dropping are deferred to follow-up PRs.

## Build & Test

```sh
# Run native Swift unit + mock `ui --app` subprocess tests (works with Command Line Tools alone)
cd apps/macos && swift run BatolinDesktopTestRunner

# Or with full Xcode installed:
cd apps/macos && swift test

# Build release thin-shell Batolin.app (+ optional .dmg)
./apps/macos/build-app.sh --dmg
```

Artifacts are written to `apps/macos/dist/` (git-ignored):
- `apps/macos/dist/Batolin.app`
- `apps/macos/dist/Batolin-<version>-macos-arm64.dmg`
