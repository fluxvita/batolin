---
"@fluxvita/batolin": patch
---

A dsh seat that names no account also starts when `config.json` takes `~/.dsh` in by its path (`"scan": [{"DSH_HOME": "/home/alice/.dsh"}]`). It was refused as not taken in, while `batolin account add --host dsh` answered that it was there already. When a seat writes the directory of an account that is taken in, but not the same way (a link to it, say), `doctor` and `seat add` now tell you what to write instead.
