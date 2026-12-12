---
"@fluxvita/batolin": patch
---

Groundwork: a LAN hub's proposals are confirmed on its members' devices. The hub's control channel takes `proposal.list`, `proposal.show`, `proposal.challenge`, `proposal.confirm` and `proposal.reject` on a LAN hub only: the signature is the confirm key's in force of the device the connection is, its account the one that may confirm the proposal, over 5.11's preimage made by the hub from the content as stored and its own network id, with a nonce bound to the connection and used once. A revoked device's confirm key is revoked with it. The preimage is one module the command line and the hub share.
