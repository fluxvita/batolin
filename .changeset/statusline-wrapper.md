---
"@fluxvita/batolin": patch
---

Seats batolin starts on Claude Code run `batolin statusline run` as their status line. It shows the person's own status line, as their account's settings define it, and passes the session's context window and rate limits to the local process for the seat's signals. It is limited to 2 seconds and never holds up or replaces what the person's own command prints.
