---
"@fluxvita/batolin": patch
---

A device that forgot its passphrase can join a LAN hub again: revoke it from another device (`batolin device revoke`), then on it run `batolin device reset-key` and `batolin device join --lan`. `device reset-key` now retires this device's confirm key with the old device (renamed to `confirm-key.replaced-<time>.json`, kept): revoking a device voids its confirm key on the hub, and a public key is registered only once. `device join --lan` then makes a new one under a new passphrase, and its refusal of a confirm key it cannot unlock says this way.
