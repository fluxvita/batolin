---
"@fluxvita/batolin": patch
---

`batolin device join` on a computer that is already registered now says how to move, and what that means. On a computer that runs a hub of its own, it used to say "batolin device reset-key first", which that hub refuses for its administrator's last device. Now it gives the steps that work: stop the hub, reset the key with `--force`, then join. If the address is this computer's own hub, it says that the command belongs on the other computer, and changes nothing.
