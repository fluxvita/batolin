---
"@fluxvita/batolin": patch
---

A device id may start with `-` (it is base64url), which the command line took for an option: `batolin device revoke`, `device rejoin` and `hub handover` now write it `--id=<device id>` in their usage, and `--id -abc` says to write `--id=-abc` instead of an unclear error.
