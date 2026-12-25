---
"@fluxvita/batolin": patch
---

A command that starts batolin's local process waits up to 20 seconds for it while it is still starting, instead of failing after 5. When the disk stood still for a few seconds, the command failed though nothing was wrong.
