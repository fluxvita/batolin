---
"@fluxvita/batolin": patch
---

A computer that stalls for a moment no longer gets your own command refused as if a session had run it: when its processes are not read in time, batolin reads them once more. When that fails too, the refusal says why (not in time, the exit code, no `ps`), as it was when the command connected.
