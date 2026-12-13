---
"@fluxvita/batolin": patch
---

`batolin hub handover` and `batolin device rejoin` confirm on the spot as the other LAN commands do (4.13, `confirmHere`). In a terminal, the proposal is shown and the person chooses to confirm, reject or leave it; with `--passphrase-file`, it is confirmed. Off a terminal without one, it is submitted and the command says how to confirm it (`batolin confirm <id>`), instead of refusing before anything is sent.
