---
"@fluxvita/batolin": minor
---

`batolin start --account <directory>` on a new computer takes in the accounts named and leaves `~/.claude` alone (#1278): nothing is written into it, and start says so. An account taken in before stays, the default one too. `batolin account rm ~/.claude` takes the default account out as long as another one is taken in, and first lists the seats that go on using it; `batolin account add ~/.claude` takes it in again.
