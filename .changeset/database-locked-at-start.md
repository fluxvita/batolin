---
"@fluxvita/batolin": patch
---

A hub, or the local process, no longer refuses to start with "database is locked" when another command (`batolin hub status`, say) looks at its database at that very moment: it waits for it, a few seconds at most.
