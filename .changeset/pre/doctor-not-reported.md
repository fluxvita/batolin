---
"@fluxvita/batolin": patch
---

`batolin doctor` no longer tells you to install the hook for a session it has just taken by its name, when that session's account has batolin's hook already. Such a session has not had a turn yet, and `doctor` now says so as an info: it reports at its next turn. The warning to run `batolin hook install` stays for a session whose account has no hook.
