---
"@fluxvita/batolin": minor
---

A seat whose sandbox could write batolin's own data directory, its program or the Node.js that runs it is not started any more: whatever sandbox you chose, batolin would then do outside it what the session wrote there. This is about seats in `workspace-write` (dsh's own when a seat names no permission mode) whose working directory holds one of these or is in one, **a dsh seat in your home directory above all**.

- Give such a seat another working directory, or `danger-full-access` if it is to have no sandbox. It starts by itself once the configuration is changed.
- `batolin status` and `batolin doctor` name the seats, and `batolin seat add` refuses to write one. One that runs already is stopped once it is idle.
- An adapter may declare `sandbox_write_modes` and `default_permission_mode`.
