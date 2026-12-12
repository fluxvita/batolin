---
"@fluxvita/batolin": patch
---

`batolin start` lets you pick accounts from a checklist, and asks for the current line only the first time. `batolin start` in a terminal shows the accounts as a checklist grouped by host (arrow keys, space, Enter), with a last entry to add a path; Ctrl-C, Ctrl-D or the input ending give up with nothing written, and the terminal is always put back as it was. Without raw mode it asks one question per account. The current line is asked only while it was never set (`local.status`'s `current_line` is now `null` until then), worded as the line commands use when they name none, whatever the directory; afterwards `start` only shows it. With `--yes`, or not in a terminal, a line never set becomes `default`. A terminal means standard input and output both.
