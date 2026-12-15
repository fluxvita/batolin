---
"@fluxvita/batolin": patch
---

Approving a new device no longer needs its user code copied: `batolin device approve` with one join waiting takes that one, with several lets you choose (the check code compared next is what ties the approval to the device in front of you); `device approve <user code>` still works, and given the check code instead it says so. `device join --lan` says which code is which: the user code to type on your other device, the check code to compare there and not type. While proposals wait for this device's confirmation, `batolin status` says so on its first line and `batolin doctor` warns (`local.status`'s `cloud.confirmable`; the hub tells your devices when it changes).
