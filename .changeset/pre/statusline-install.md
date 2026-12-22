---
"@fluxvita/batolin": patch
---

`batolin statusline install` lets the Claude Code sessions you open yourself report their context window and rate limits to batolin; it is off by default. It replaces the `statusLine` in your Claude Code settings with batolin's, which still shows your own status line. Your own is recorded, and the settings file is backed up first. `batolin statusline uninstall` puts your own back. If you changed the status line since, it is left alone.
