---
"@fluxvita/batolin": patch
---

`batolin seat show` gives an `attach:` line: the command that enters the seat's running session the host's own way. For Claude Code it is `claude attach <id>`; for an Antigravity CLI conversation it is `agy --conversation=<id>`. It is given for any seat whose session has an id the host lists, including a session you opened yourself and batolin claimed by its name. It is shown to operators only; a conversation in the Antigravity app has none and is opened in the app.
