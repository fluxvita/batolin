---
"@fluxvita/batolin": patch
---

`batolin account add --host dsh` takes a dsh home in as an account and puts batolin's plugin into a dsh profile: `batolin account add --host dsh [<DSH_HOME>] --profile <name>`. `~/.dsh` is an account only when you add it yourself. `batolin account rm --host dsh` takes the plugin out of the profiles it went into, and `batolin uninstall` takes it out of all of them. `batolin start` lists dsh, unchecked; choosing it takes `~/.dsh` in. dsh 0.3 or later is needed.
