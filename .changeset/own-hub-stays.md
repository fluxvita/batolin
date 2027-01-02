---
"@fluxvita/batolin": patch
---

`batolin uninstall --purge` on the computer that is the hub, without `--purge-hub`, no longer revokes this computer on its own hub: the data stays, and the next `batolin start` goes on with it. It failed there when the administrator had no other device.
