---
"@fluxvita/batolin": patch
---

`batolin uninstall --purge` deletes the data directory also when the hub or cloud cannot be reached (offline, or not connected within 10 seconds), instead of keeping it. It says first that the device is not revoked and stays registered there, and that `batolin device revoke <name>` on another device revokes it. When the hub is reached, the device is revoked first, as before. `--json` gives `revoke: "unreachable"` for this case.
