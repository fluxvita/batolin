---
"@fluxvita/batolin": patch
---

What a session, another person or an outside event writes can no longer act on your terminal through batolin's output: an escape sequence, a line break or a direction mark in a message's body, a run log's reason, or the name of a directory, an account or a session could clear the screen or forge a line. Such characters are shown as `?` in the text output of every command, and line breaks too wherever batolin prints a line of its own. Emoji and Persian or Arabic text are left as they are. `batolin msg get` does this only on a terminal: a session that reads a message, or a pipe, gets it unchanged; so does `--json`.
