---
"@fluxvita/batolin": patch
---

A message to an Antigravity conversation of the command line `agy` that joined a seat now starts a turn on it, whatever its title. The turn runs in an `agy` of its own, not in a window you have open: that window shows it only when you enter the conversation again, as `batolin join` says. The conversation is that seat again when it is opened again, and it can wait for a seat that another session has, over a restart of batolin too. Have the main conversation join, not a subagent: a subagent's `join` is refused. The desktop app's conversations are not woken, as before.
