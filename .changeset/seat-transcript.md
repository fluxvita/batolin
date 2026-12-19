---
"@fluxvita/batolin": patch
---

`batolin seat show <seat> --follow` keeps following the seat's state, printing it again each time it changes. With `--transcript` it also follows the seat's session's own conversation, read-only: the last `--tail <n>` entries (50 by default), then each new one, a line each with its time, kind (user, assistant, tool call or result, or a batch batolin brought in) and text. Only an operator can use it, and only for a seat on this device whose host's adapter reads its sessions' records (Claude Code, Antigravity). The local process asks the seat's adapter for the record and checks each entry again; nothing is written into the session.
