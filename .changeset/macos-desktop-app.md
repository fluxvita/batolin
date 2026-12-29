---
"@fluxvita/batolin": minor
---

Adds a v1 native macOS desktop shell (`apps/macos`) aligned with decision record 0060 and specification 4.13. The app launches `<data directory>/bin/batolin ui --app` with the inherited environment unchanged, parses the single stdout JSON handshake (`{url, version, contract: 1}`) without logging the one-time token, keeps stdin open until quit so the child exits cleanly on EOF, locks WebView navigation and bridge calls to the exact `127.0.0.1:<port>/<prefix>/`, displays non-default `BATOLIN_HOME` paths persistently in the window, uses a non-persistent data store with Web Inspector off in release builds, restricts the page-to-app bridge strictly to numbers, booleans, and fixed words (no free text, clipboard, `openExternal`, or `revealFile`), routes user-clicked `https` external links through `WKUIDelegate` after page confirmation, and delivers lock-screen-safe notifications carrying only event kind and count.
