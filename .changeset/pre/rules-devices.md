---
"@fluxvita/batolin-protocol": patch
"@fluxvita/batolin": patch
---

Groundwork: the rules file reads `version` 2, which adds `devices`: `[{device, match}]` binds names to the device that alone registers them on a line on the cloud. A device written twice, or a name two devices could both match, is rejected; on a line only on this device `devices` has no effect and `batolin rules check` says so. A device reports the rules versions it reads in its `hello` to the cloud (`rules_versions`).
