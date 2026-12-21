---
"@fluxvita/batolin": patch
---

The local process takes `local.follow` (operators only): `local.status` whole first, then, as they change, the top-level fields that have a source of change (the cloud, the adapters, the built-in adapters, the accounts and other devices' accounts, the wildcard seats, the current line), several changes within 250 ms merged into one, without polling. `batolin ui`'s page follows it too, and with a local process too old for it the page's stream asks `local.status` every 5 seconds instead.
