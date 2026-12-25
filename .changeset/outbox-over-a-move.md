---
"@fluxvita/batolin": patch
---

A message sent while a computer could not reach the LAN hub is no longer lost when the hub has moved to another address meanwhile (`batolin hub handover`): it goes out once the computer has found the hub again. Before, it was dropped, and its sender told that it was not sent.
