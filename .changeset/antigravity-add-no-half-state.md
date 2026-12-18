---
"@fluxvita/batolin": patch
---

`batolin account add --host antigravity` (and choosing Antigravity in `batolin start`) no longer turns Antigravity on when batolin's plugin cannot be put in place, for example before Antigravity was ever opened on this machine. It changes nothing, says why, and exits 1; once the cause is fixed, the same command turns Antigravity on with its plugin.
