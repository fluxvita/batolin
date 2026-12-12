---
"@fluxvita/batolin": patch
---

Groundwork: a device joins a LAN hub with a committed check code. The hub takes `POST /lan/join/commit` and `/lan/join/reveal`, gives the device code the device polls the token endpoint with (the approved token carrying the account, network id, epoch and certificate fingerprint), and `join.claim` on a member's control channel makes the `device.approve` proposal, which carries the joining device's confirm key and the check code. Confirmed, the device and its confirm key are registered in one transaction, the key the one the join was made with. A LAN hub takes no join key and has no `/oauth/device_authorization`. The check code is one module the command line and the hub share.
