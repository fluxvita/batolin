---
"@fluxvita/batolin": patch
---

A new proposal id never starts with `-`, so `batolin confirm <id>` is never taken for an option (one random id in 64 did). An id issued before still works after `--` (`batolin confirm -- <id>`), and the hints that name one say so.
