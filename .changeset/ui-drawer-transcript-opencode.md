---
"@fluxvita/batolin": patch
---

Coalesce rapid `seat.transcript.follow` streaming entries over an 85ms window in the seat drawer, collapse the drawer into a clean single-column layout when a host adapter provides no session transcript, and show non-sandboxed permission modes such as OpenCode's `"read-only"` as `"Mode: read-only"` rather than `"Sandbox: read-only"`.
