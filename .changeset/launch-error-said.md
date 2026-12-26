---
"@fluxvita/batolin": patch
---

When a host's adapter fails with an error of its own while it starts a seat, the start counts as failed: `batolin status` and `batolin log` say why. Before, the seat stayed stopped with nothing said.
