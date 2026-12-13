---
"@fluxvita/batolin": patch
---

A proposal's `initiator.user` is the initiator's stable identifier (`lan:<name>` on a LAN hub, `<provider>:<account>` on a public deployment), not the hub's own id for the user. `batolin confirm` now shows who proposed it by that identifier. A hand-over to the administrator's own device no longer says that the administrator's identity moves.
