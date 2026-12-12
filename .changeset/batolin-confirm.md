---
"@fluxvita/batolin": patch
---

Groundwork: `batolin confirm [<proposal_id>] [--reject] [--passphrase-file <path>]` confirms or rejects a proposal on a LAN hub with this device's confirm key. It shows the proposal (its kind, who proposed it and when, its key points; a rules change lists what may give more than before first), computes the content's hash itself, asks the passphrase, signs the hub's challenge and sends the signature through the local process, which never sees the passphrase or the key. Without a proposal id it lists the ones to choose from. `cloud.control`'s parameter is `operation` (a request's parameter named `op` was lost under the frame's own), and `proposal.list` gives `created` in Unix milliseconds, as `expires_at`.
