---
"@fluxvita/batolin": patch
---

`batolin session ls` shows the directory of the sessions open in dsh, which was always empty. The columns of every table line up when a name in it is Chinese. `batolin account add --host dsh --dsh <path>` has batolin run that dsh from then on when it has none yet: a dsh not on `PATH` was used for the plugin alone, and no session of it was ever seen.
