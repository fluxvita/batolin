---
"@fluxvita/batolin": patch
---

`batolin doctor` no longer warns that the Codex and OpenCode adapters cannot list the sessions in the default environment. Nothing was wrong: batolin works with these hosts by the sessions it starts itself, and lists no others. `batolin account ls --host opencode` says so in the place of `cannot list`.
