---
"@fluxvita/batolin": patch
---

A name cannot forge a line of batolin's output any more. Names of directories, accounts and sessions can be chosen by a session; what batolin's commands print of them now shows characters that are not seen (escape sequences, line breaks, direction marks) as `?`. This covers `doctor`, `start`, `status`, `seat show`, `account`, `rules check`, `uninstall`, and the hook and status line commands. `seat show` says so when the command to open a session holds such a character.
