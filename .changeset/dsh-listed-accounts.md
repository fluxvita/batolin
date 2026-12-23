---
"@fluxvita/batolin": patch
---

`batolin doctor` no longer warns that the dsh adapter cannot list an account's sessions when batolin simply has no session of its own there.
- A dsh session you opened keeps its seat while dsh is closed or batolin's plugin reconnects. The seat is freed once the session is deleted.
