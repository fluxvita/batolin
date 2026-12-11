---
"@fluxvita/batolin": patch
---

`batolin --version` prints the command line's own version without starting or reaching the local process. `batolin doctor` shows both the command line's version and the local process's, and when they differ (after an upgrade, the local process started by the earlier version is still running) warns to run `batolin local stop`.
