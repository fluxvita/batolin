---
"@fluxvita/batolin": patch
---

The LAN hub can be handed over to another computer, and the devices follow it.

- `batolin hub handover <device name>` (or `--id <device id>`), run by the administrator, submits the hand-over and confirms it there. Until the target confirms it, the administrator can withdraw it (`batolin confirm --reject`). If the target is another account's device, the administrator's identity goes to that account.
- `batolin hub accept` on the target confirms it with that device's confirm key, takes the hub's state over and starts the new hub. It asks about the same user as `hub start`, and checks the new address and port before anything is confirmed (7443 unless `--listen` says).
- If it stops half-way, `batolin hub status` says where it stands and what to do next, and `hub accept` again goes on with it. `batolin hub accept --abandon` gives it up when that is safe: before the commit; once the old hub says the hand-over failed (read without sending the commit again); or, if the old hub cannot be reached, once you confirm it is gone (`--old-hub-gone` off a terminal), after the consequence is stated.
- The old hub tells each device where the new one is, and the devices follow it: its signature is checked against the pinned certificate. A device that was away follows it once back, for 7 days.
- After that, `batolin device rejoin <device name>` on a connected device marks it for 24 hours, and `batolin device join --lan <address> --rejoin` on it joins again with its own keys and a check code you compare. Its name, lines and confirm key stay as they were.
