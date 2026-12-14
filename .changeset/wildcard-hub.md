---
"@fluxvita/batolin": patch
---

Wildcard seats across devices: on a shared line, a device holds its wildcard seats' prefixes on the hub (`name.hold`), and a message from another device to a new name under one (`dev002`) is registered by the hub for that device and starts the seat there. `local.status`'s `wildcard_seats` says whether the hub holds the prefix (`held`, `refused` with the reason, or `pending`), and doctor warns when it refused. The prefixes reach other devices in `sync.pull`'s new `holds` field, which older versions ignore: they keep answering `unknown_name` for such names.
