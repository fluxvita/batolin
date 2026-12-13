---
"@fluxvita/batolin": minor
"@fluxvita/batolin-protocol": minor
---

Several computers of one local network work together through a LAN hub that one of them runs.

- **The hub.** `batolin hub start` sets the hub up the first time: its certificate, network and the administrator's account (`--admin`), and this computer's confirm key (its passphrase typed twice, or `--passphrase-file`). It listens on this computer's private Ethernet or wireless address, port 7443 (`--listen <address>[:<port>]` names one), and always on 127.0.0.1, through which this computer's own device reaches it. If this user's sessions are attached to a Claude account, it states that they could change the hub's data and asks first (`--same-user` off a terminal). `batolin hub stop` and `batolin hub status` stop and show it. While it runs, the hub asks the computer not to sleep when idle (`--allow-idle-sleep` lets it).
- **Joining.** `batolin device join --lan [<address>[:<port>]]` joins another computer. Without an address, it finds the hubs on the network by mDNS and lists them. It prepares the device's confirm key, then shows a user code and a check code. On a device of yours already joined, `batolin device approve <user code>` shows the same check code and asks whether the device is at hand. Approved, the joining device asks whether the account is yours (`--account lan:<name>` off a terminal), then pins the hub's certificate. `batolin device approve --list` and `--reject <index>` show and clear the joins waiting. Joining and approving run in your own terminal only.
- **Addresses.** The hub follows its computer's address on the same interface and network, and its devices find it again at a new address (the same certificate) by mDNS. If its address is gone, it listens on 127.0.0.1 only until `batolin hub start --listen <address>`, run while it is stopped, gives it another; the port and the certificate stay.
