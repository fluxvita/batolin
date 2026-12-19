---
"@fluxvita/batolin": patch
---

`batolin ui`'s page can decide what waits on a LAN hub (4.13). It lists the proposals this device's account may decide and the joins waiting. It shows a proposal's confirmation page, rendered here with the changes that may give more than before listed apart, and the content's hash, computed here. It confirms or rejects a proposal with the passphrase of this device's confirm key as the proof of presence, signing only the content that was shown. When the content changed meanwhile, nothing is signed (`content_changed`). It claims or clears a join request. `ui.info` gives `presence: ["passphrase"]`. Off a LAN hub, these requests answer `not_lan`.
