---
"@fluxvita/batolin": minor
---

`batolin account ls`, `account add <config directory>` and `account rm <config directory>`: the accounts batolin looks for sessions in. `add` writes the account (its real path) into `adapters.<host>.scan` in `config.json` and installs its hook; `rm` takes it out. The local process makes the change, to `scan` alone, backing the file up first (`config.json.bak`), or creates `config.json` when there has never been one; an invalid one is left for you to fix. The default account cannot be removed.
