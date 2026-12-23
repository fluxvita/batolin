---
"@fluxvita/batolin": patch
---

`batolin doctor` warns about a declared dsh seat whose permission mode is only in `start.env` (`DSH_PERMISSION_MODE`) when its working directory covers batolin's own files: 0.3.0 will look at `start.permission_mode` alone and not start it. Write the mode as `start.permission_mode`.
