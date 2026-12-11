---
"@fluxvita/batolin-protocol": patch
"@fluxvita/batolin": patch
---

The rules file reads `version` 3, which adds `grants` (what a collaborator's names may do) and `open` (messages opened across users); on a line only on this device they have no effect, and `batolin rules check` says so. A device now reports that it reads rules version 3. The cloud does not take `grants` or `open` yet (it keeps no collaborators so far), and gives a device that reads only an older version the rules at the highest version it reads.
