---
"@fluxvita/batolin": patch
---

Groundwork: `batolin line share <line>` puts a line of this device's own on the cloud, its rules file as the first rules (checked first as far as this device can: valid by 4.15, at most 256 KiB, the hub bound by `devices`), this device taking part in it. `batolin device lines` lists the lines on the cloud this device takes part in, and `device lines add <line>` and `remove <line>` change them. Each confirms on the spot on a LAN hub when this account confirms (4.13), and takes `--passphrase-file`.

`local.status`'s `cloud` gives `lines`. On a line newly taken part in, when this device's rules file is the very rules pulled (as after `line share`), the local process records it as the draft's base, so a change can be pushed without a pull first; the file is never written then, and a file that differs is left as a draft as before.
