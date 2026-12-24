---
"@fluxvita/batolin": patch
---

A command in an agent session can no longer use up another session's connections to batolin by naming that session. Where only the host's process tells which session a command is in, its connections count for that process, whatever session it says it is.
