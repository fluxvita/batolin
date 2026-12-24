---
"@fluxvita/batolin": patch
---

A Claude Code session keeps its seat over `/clear`. It is told again which seat it is, and messages that arrive in between wait for it. It needs batolin's hook in that account; without the hook, a session named `<line>:<seat>` takes its seat again by its name, and any other has to join again.
