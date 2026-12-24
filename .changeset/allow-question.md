---
"@fluxvita/batolin": patch
---

`batolin start` asks whether sessions may run batolin's commands without Claude Code asking you each time as a question of its own, after the list of accounts, and once: it says what each answer means, and No is the default. Before, every account in the list was followed by a box "also allow batolin's commands". The new `batolin account allow-batolin` changes it at any time, and `--undo` takes back only that, with the hooks left as they are.
