---
"@fluxvita/batolin": patch
---

`batolin local stop` returns once the local process has exited, not when it closes the connection, so the next command no longer fails with "connection to the local process lost". A command that does reach a local process on its way out waits for it to exit and starts it again. `batolin start`, when it replaces an older version, and `batolin uninstall` wait for the exit too, and `uninstall --purge` deletes the data directory only after it.
