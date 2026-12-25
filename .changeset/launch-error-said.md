---
"@fluxvita/batolin": patch
---

When a host's adapter fails with an error of its own while it starts a seat, the start counts as failed: `batolin log` says why, and so does `batolin status` once batolin does not try again by itself. Before, the seat stayed stopped with nothing said.
