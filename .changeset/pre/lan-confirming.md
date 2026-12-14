---
"@fluxvita/batolin": patch
---

On a LAN hub, what changes the network is confirmed on your own devices, with a key only you can unlock.

- **The confirm key.** Each device has one, made when it joins (or when the hub starts) and kept in `<data directory>/confirm-key.json`, encrypted under a passphrase of at least 12 characters. The passphrase is typed in a terminal without echo, or read from a file only its owner may read (`--passphrase-file`), never from an argument, an environment variable or standard input. `batolin device passphrase` changes it. The local process never reads the key.
- **Confirming.** `batolin confirm [<proposal id>]` shows a proposal (its kind, who proposed it, by their `lan:<name>`, and its key points; a rules change lists first what may give more than before), asks the passphrase and confirms it; `--reject` rejects it. Without an id it lists what waits for your account.
- **On the spot.** The commands that submit a proposal (`line share`, `device lines add` and `remove`, `rules push`, `device reset-key`, `hub handover`, `device rejoin`) confirm it right there when your account confirms it. In a terminal, they show the proposal, let you confirm, reject or leave it pending, then ask the passphrase; with `--passphrase-file`, they confirm it. Off a terminal without one, they submit it and say how to confirm it (`batolin confirm <id>`).
