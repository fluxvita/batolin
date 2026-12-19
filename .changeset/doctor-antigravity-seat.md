---
"@fluxvita/batolin": patch
---

`batolin doctor` no longer warns about an Antigravity seat just taken, when batolin's plugin of this version is in Antigravity: like a Claude Code session whose account has the hook, it says the seat has not reported yet (an info). Without the plugin it still warns, now pointing to `batolin account add --host antigravity` instead of `batolin hook install`, which Antigravity does not have.
