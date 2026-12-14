---
"@fluxvita/batolin": patch
---

`batolin status` (and `status.get` without a seat) lists the seats of other devices on a shared line too, fetched from the hub in one round trip: each says which of your devices it is on, and why its state is unknown when it is (not connected to the hub, not reported yet, its device offline, or a source on another device). Before, only `--follow` showed them.
