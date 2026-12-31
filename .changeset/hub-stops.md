---
"@fluxvita/batolin": patch
---

An update no longer leaves the network without a hub (#1249). A LAN hub that was told to stop waited for good for a computer that had gone just as its connection was closed. It now cuts such a connection off after a few seconds and is gone after ten at most. `batolin start` ends an older hub that has not stopped after 25 seconds, once it is certain that the process is this hub's, and starts the new one; its data is written in transactions, and messages on their way are sent again. Where no hub runs in the end, that is the last thing `batolin start` says, with what to run.
