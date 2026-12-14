---
"@fluxvita/batolin": patch
---

`batolin device approve` no longer needs the user code copied from the new device: with one join waiting it takes that one, with several it lets you choose (the check code compared next is what ties the approval to the device in front of you); `device approve <user code>` still works. While proposals wait for this device's confirmation on a LAN hub, `batolin status` says so on its first line and `batolin doctor` warns; the hub tells your devices when that changes (`proposals.changed`), and `local.status` gives the count as `cloud.confirmable`.
