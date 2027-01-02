---
"@fluxvita/batolin": patch
---

Running `batolin join` right after reopening a session that batolin started for a declared seat now keeps that seat immediately instead of asking to run `batolin seat rebind`. Previously, during the first few seconds before the session was claimed again, `batolin join` refused it as a declared seat.
