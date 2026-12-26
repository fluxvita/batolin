---
"@fluxvita/batolin": patch
---

A seat removed with `batolin seat unregister` stays removed: its session, if it is named for the seat, no longer makes it a seat again by itself, open or closed, and also not after batolin is started again. `batolin join` in it does, or another name. The command says so.
