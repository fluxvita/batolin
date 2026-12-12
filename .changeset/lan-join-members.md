---
"@fluxvita/batolin": patch
---

Groundwork: a LAN hub's members see and clear pending joins, and a joining device can withdraw. On a member's control channel `join.list` lists the joins waiting for approval (index, device name, address, when, never the user code), and `join.reject` clears one, the new device's poll then denied. `device.withdraw` revokes the caller's own device without a confirmation (its confirm key with it), for a device whose person does not recognize the account it was approved into.
