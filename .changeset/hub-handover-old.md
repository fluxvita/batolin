---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

Groundwork: a LAN hub can be handed over, its side (5.11 "移交中枢"). `hub.handover {device}`, submitted by the administrator's device, is confirmed by the administrator, then by the target device's account. Both confirmed, the hub is handing over: every change answers `hub_moving`, pending proposals are cancelled (`hub_moved`), the relay delivers nothing; it is persisted, so a restart is still handing over. `hub.transfer` (the target's connection, once, the new hub's address, certificate and fingerprint checked first) streams every table handed over in chunks with their digest; `hub.transfer.commit` signs `hub.moved` with the certificate's key, records it, answers it and pushes it to every device; from then on every connection gets it before its hello and is ended. Ten minutes without a commit, the hub is unfrozen and the hand-over failed (`transfer_failed`). At `hub.moved`'s `exp` the old hub removes its key and its state. New error codes `hub_moving` and `transfer_failed`. Nothing takes the hub over yet (`hub accept` comes later), and devices do not follow `hub.moved` yet.
