---
"@fluxvita/batolin": patch
---

`batolin uninstall --purge` with the hub or cloud unreachable says why as it is: "cannot be reached now (offline)" when the connection is refused, or "did not connect within 10 s" after waiting, no longer "within 10 s" for a refusal that came at once. It exits 1, since the device is not revoked yet, and says so on its last line, with the `batolin device revoke` command to run on another device. A Claude account directory that is not there no longer fails the uninstall (`hook uninstall` reports it `unchanged`). `hook install` and `hook uninstall` say once, not twice, what they left alone.
