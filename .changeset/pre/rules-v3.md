---
"@fluxvita/batolin-protocol": patch
"@fluxvita/batolin": patch
---

Groundwork: the rules file reads `version` 3, which adds `grants` (what a collaborator's names may do) and `open` (messages opened across users); on a line only on this device they have no effect, and `batolin rules check` says so. The cloud does not take `grants` or `open` yet (it keeps no collaborators so far). It gives a device rules at a lower version only when nothing of version 3 is in use: rules with `grants` or `open` go at version 3 as they are, and a device that does not read 3 keeps the rules it had.
