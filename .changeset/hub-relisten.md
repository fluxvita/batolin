---
"@fluxvita/batolin": patch
---

`batolin hub start --listen <address>[:<port>]` moves a LAN hub that is set up already to another address. The hub must be stopped first (`batolin hub stop`). The port stays unless given, and the certificate and network stay, so the other devices find the hub at its new address. Before, `--listen` was refused on a hub that existed, although `doctor` pointed at it when the hub's address was lost.
