---
"@fluxvita/batolin": patch
---

A setup command run by a session that cleared its session variables, in a session the adapter does not list (so the local process takes it for an operator), is still treated as a session: the command line asks its own process tree (4.2) too, and applies the session's checks.
