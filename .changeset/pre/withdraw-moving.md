---
"@fluxvita/batolin": patch
---

A new device that withdraws itself during `batolin device join --lan` (its account not recognized, say) no longer gives up at once when the hub is handing over: it tries again, waiting up to a minute between tries, for up to 30 minutes, and says what it waits for. When the hand-over completes, it checks the old hub's `hub.moved` against the certificate it saw and withdraws itself on the new hub. Nothing is written meanwhile; if it still cannot withdraw, it says the device stays valid on the hub and to revoke it from another device.
