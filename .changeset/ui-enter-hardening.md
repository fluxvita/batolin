---
"@fluxvita/batolin": patch
---

`batolin ui`'s "enter" runs a seat's attach command more strictly. The command's first word must be a program, not an option or an assignment. Only the host's declared account variables are passed, never one such as `PATH` or `LD_PRELOAD`. On Linux, no terminal is opened when the script's path is not plain. An adapter declaring an `attach_command` that starts with an option is refused, and a host id starting with `-` is never put into one.
