---
"@fluxvita/batolin": patch
---

`batolin doctor` and `batolin seat add` warn about more dsh seats that 0.3.0 will not start: those whose working directory is or covers your home directory, dsh's own program or the seat's dsh account, not only batolin's own files. It also warns about a declared dsh seat whose permission mode is only in `start.env` (`DSH_PERMISSION_MODE`) when its working directory is such a one: 0.3.0 will look at `start.permission_mode` alone and not start it. Write the mode as `start.permission_mode`.
