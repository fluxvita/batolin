---
"@fluxvita/batolin": patch
---

Groundwork: `batolin device join --lan <address>[:<port>]` joins a LAN hub with a committed check code. It prepares the device's confirm key first (`confirm-key.json` unlocked once with its passphrase, or a new one under a new passphrase, taken away again if the join ends before approval), shows the user code and check code to approve with `batolin device approve` on another of the person's devices, and writes `cloud.json` pinned to the hub's certificate once the approved account is recognized: `--account lan:<name>` (required out of a terminal), or the person's yes. `--pair` and `--rejoin` are not in this version.
