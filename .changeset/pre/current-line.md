---
"@fluxvita/batolin": minor
---

The current line: `batolin line use <line>` sets the line that commands run by you (an operator) without a line act on; it is kept across restarts, `local.status` gives it (`current_line`), and `batolin doctor` warns while it does not exist. The text output of a command on a line (`status`, `seat show`, `log`, `queue`, `sub ls`, `msg recent`, `rules explain`) names the line first. Sessions are not moved by it: an unclaimed session without a line stays on `default`. `rules show` says when a line has no rules file and goes by the defaults (source `default`).
