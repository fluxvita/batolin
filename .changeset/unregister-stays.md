---
"@fluxvita/batolin": minor
---

A seat removed with `batolin seat unregister` stays removed: its session, if it is named for the seat, no longer makes it a seat again by itself, open or closed, and also not after batolin is started again. A session that is named like a seat and is none (it left, the seat was removed, or another session was given it) is told apart in `batolin status`, `batolin doctor` and `batolin session ls`, with why, when, and what to do. `batolin leave` in such a session has it not asked again. Claude Code says it to you in the window when you open such a session again, and what to tell the session to have the seat back; the session knows as well, in Antigravity too, and asks you before it joins.
