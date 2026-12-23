---
"@fluxvita/batolin": patch
---

Ask a session to join a line as a seat, and it does: it runs `batolin join <line>:<name>`, and is that seat again when it is closed and opened again. No credential is printed. When another session has the seat, it waits and takes the seat once that one closes. `batolin leave` leaves the seat, or stops waiting, and the session goes on; its name does not bring it back. **Scripts that use `batolin seat register`:** it no longer makes a line that is not there, but fails with the lines there are; add `--new-line` to make one (in a terminal, it asks).
