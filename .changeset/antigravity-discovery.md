---
"@fluxvita/batolin": patch
---

batolin can find Antigravity conversations. With `adapters.antigravity.enabled` set to `true` in `config.json`, the local process starts the Antigravity adapter that comes with batolin; it reads the conversation lists of the Antigravity app and of its CLI (`agy`) and takes a conversation titled `<line>:<seat>` as that seat, as it does for a Claude Code session named so. Messages are not delivered to Antigravity conversations yet, and a seat declared to start one fails with that reason.
