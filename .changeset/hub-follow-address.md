---
"@fluxvita/batolin": patch
---

Groundwork: a LAN hub follows its interface's address (5.11 "地址与监听"). Every 30 seconds it looks at the interface it chose:
- **A new address on the same network:** the hub listens there (the same port) before it closes the old listener, and updates `hub.json` and its mDNS advertisement.
- **No address on that network any more:** it listens on 127.0.0.1 only and says goodbye on mDNS, and comes back by itself when the network does.
- **An address written with `--listen`:** never followed; once gone, the hub listens on 127.0.0.1 only.

A device that wakes up or finds its network changed also looks for its hub by mDNS again at once, its search's backoff started anew. A LAN hub's reconnections back off to 60 seconds at most (5 minutes stays for a public deployment).
