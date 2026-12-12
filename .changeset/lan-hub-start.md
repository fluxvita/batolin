---
"@fluxvita/batolin": patch
---

Groundwork: `batolin hub start`, `hub stop` and `hub status` run a LAN hub on this machine (5.11), and this machine's own device reaches it. The first `hub start` sets the hub up: its certificate, network identifier and epoch, the administrator's account, this device's confirm key (its passphrase typed twice, or `--passphrase-file`) registered with the hub in the same transaction, then starts the hub's process detached and writes `cloud.json` pinning the hub's certificate at 127.0.0.1. A port of 0 is picked by the system once and kept. `cloud.json` takes `fingerprint`, `certificate`, `network_id` and `epoch` in `lan` mode (all four, agreeing); a device in `lan` mode trusts only the pinned certificate, for its token requests and its connection, and names the network in its renewals. `hub stop` ends every device connection with `shutdown`. Other devices cannot join yet.
