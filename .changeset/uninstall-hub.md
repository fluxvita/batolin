---
"@fluxvita/batolin": patch
---

`batolin uninstall` on a LAN hub's computer no longer ends the network without a word. It says the computer is the hub and that every other device loses it, recommends `batolin hub handover` first, and stops the hub's process with the local process (its enabled mark kept). `--purge` then keeps the whole data directory, the hub's data with it, and says why; `--purge --purge-hub` deletes it too. `--json` gives `hub: {stopped, kept}`.

`batolin device join <address>` without `--lan`, reaching a LAN hub, says the certificate is not trusted and to add `--lan` if it is a LAN hub (it never takes the LAN flow by itself).
