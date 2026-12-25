---
"@fluxvita/batolin": minor
---

A seat whose sandbox could write batolin's own data directory or program, the Node.js that runs it, the host's program the seat runs, or the account directory it runs in (`DSH_HOME`), is not started any more: those run, or are loaded, outside the sandbox you chose. This is about seats in `workspace-write` (dsh's own when a seat names no permission mode) whose working directory holds one of these or is in one, or with one of them in a temporary directory: **a dsh seat in your home directory above all**, which is not started wherever batolin's own files are.

- Give such a seat another working directory, or `danger-full-access` if it is to have no sandbox. It starts by itself once the configuration is changed.
- Only `start.permission_mode` counts. A dsh seat whose mode is written elsewhere (`DSH_PERMISSION_MODE` in `start.env`, say) is taken as `workspace-write`: write the mode as `start.permission_mode`.
- `batolin status` and `batolin doctor` name the seats, and `batolin seat add` refuses to write one. One that runs already is stopped once it is idle.
- An adapter may declare `sandbox_write_modes` and `default_permission_mode`.
