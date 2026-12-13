---
"@fluxvita/batolin": patch
---

On a LAN hub, what batolin says names the hub, not the cloud. This covers command output (`line share`, `device lines`, `rules`, `device connect`, `device reset-key`, `uninstall`, `doctor`, `local status`), errors from the local process, and the account notices: those no longer mention the cloud's pages, passkeys or the device code flow, and, if it was not you, point at `batolin device list` and `batolin device revoke`. A device leaving a LAN hub with `device reset-key` is told to join again with `--lan`. A public deployment's text is unchanged.
