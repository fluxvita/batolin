---
"@fluxvita/batolin": patch
---

A dsh seat with no API key, or whose account is not signed in, says so: `batolin status` and `batolin doctor` name the reason and what to do, and the messages for the seat wait in its queue until it can start, where they were taken as delivered and never read. A later turn of a dsh seat that ends in an error leaves the seat `blocked`, where it was shown as idle.
