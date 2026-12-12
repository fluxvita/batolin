---
"@fluxvita/batolin": patch
---

Groundwork: the LAN hub's process, in this package under `hub/lan/` (5.11, decision 0028). It puts the hub's core together with the LAN's own accounts (`lan:<name>`, the first the network's administrator, in a LAN migration chain of their own) and no web side; it listens with TLS and its own certificate on 127.0.0.1 and on its LAN address at one port, gives tokens by renewal, and takes device connections over `wss`. A DPoP proof and a renewal's audience may name any address it listens on. The hub's certificate is valid from 2000-01-01T00:00:00Z to 9999-12-31T23:59:59Z, whenever it is made. Nothing starts it yet (`batolin hub start` comes later).
