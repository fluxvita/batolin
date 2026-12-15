---
"@fluxvita/batolin": patch
---

A local process started from inside an Antigravity conversation no longer keeps that conversation's variables, the credential of the Antigravity app's local interface among them: they are cleared as Claude Code's are, also before the Antigravity adapter has connected once, so the adapters the local process starts never inherit them.
