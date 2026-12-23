---
"@fluxvita/batolin": patch
---

A device no longer drops its connection to the hub when an unrelated network address of the computer changes. macOS gives the AirDrop interfaces a new address every few minutes, which cut every hub connection each time, even one over 127.0.0.1, and failed the requests on their way with `offline`. The connection is now made again only when the address it uses itself is gone, and after sleep as before.
