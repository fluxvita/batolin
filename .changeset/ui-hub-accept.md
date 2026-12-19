---
"@fluxvita/batolin": patch
---

`batolin ui`'s page can take over a LAN hub handed over to this device (4.13). `hub.addresses` lists the private addresses `hub start` chooses among. `hub.accept` gives the second confirmation, which must be of a hand-over of the hub to this very device and of the content shown, with the confirm key's passphrase as the proof. The port is checked free first. Then the new hub is started here, as `batolin hub accept` does. With a host account attached, it needs `same_user`, as `hub start` does.
