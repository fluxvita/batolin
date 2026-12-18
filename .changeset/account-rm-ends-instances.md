---
"@fluxvita/batolin": patch
---

`batolin account rm <config dir>` now ends the instances of the sessions opened in that account: their claims are let go, so a session by the same name can be claimed again, and each seat keeps its name, queue and subscriptions. This also works when the account was taken out while the local process was not running. Sessions in accounts that were never in the list are left alone.
