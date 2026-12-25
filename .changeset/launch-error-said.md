---
"@fluxvita/batolin": patch
---

When a host's adapter fails with an error of its own while it starts a seat, the start counts as failed and `batolin status` says why. Before, the seat stayed stopped with nothing said.
