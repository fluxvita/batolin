---
"@fluxvita/batolin": minor
---

An old LAN hub that comes back after it was restored elsewhere does not run beside the new one: it asks you first. A hub now looks for another made with its own key before it listens, and every 10 minutes while it runs. `batolin hub superseded` shows the other's certificate code: say that you restored it, and the old hub is put aside, nothing deleted, and its computer joins the new one; say that you did not, and the hub goes on and tells you to give it a new certificate, as somebody has your backup. `batolin hub status` and `batolin doctor` show it, and your devices are told. A wrong yes is undone with `batolin hub restore <the directory put aside> --stale`. `batolin hub remove` no longer says that a hub is in use when its network has a later one.
