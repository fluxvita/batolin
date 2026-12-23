---
"@fluxvita/batolin": patch
---

`batolin hub status` on a hub handed over to another device says so right after whether it runs: to which device, at which address and epoch, that it is frozen, and until when it still tells devices that come late where the network went (`moved_away` under `--json`). It used to show only "running ... epoch 1". After `batolin hub start`, this machine's own batolin connects to the hub at once, instead of after the back-off of its failed tries (it took about 7 seconds).
