---
"@fluxvita/batolin": patch
---

A LAN hub handed over to another device retires once its hand-over expires, as 5.11 now says. It stops for good and removes its key and its state, and leaves one record, `handed-over.json`. `batolin hub status` then reads that record: which device the hub went to, where, when, and that this device is a member of it now. A hub whose hand-over expired while the computer was off retires at its next start, before it listens or announces itself. `batolin hub start` on that computer later makes a new network and removes the record first.
