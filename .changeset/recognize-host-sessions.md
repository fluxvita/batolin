---
"@fluxvita/batolin": patch
---

A command run inside a host's session is now recognized by that host's processes as well, so it is treated as a session's and not as yours. This covers sessions you open in dsh and dsh-tui, conversations in the Antigravity app, and a `claude` that no adapter lists. Your own terminals work as before. What only you may do, a session must leave to you: run it in your own terminal. This is a guardrail, not a security boundary.
