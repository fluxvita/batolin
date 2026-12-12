---
"@fluxvita/batolin": patch
---

Groundwork: `batolin hub user reset <name> --local --key <file>` finishes resetting a LAN hub's administrator's confirm key on the hub's machine. It gives the running hub the reset file `batolin device confirm-key reset --local` wrote, through the hub's own route on 127.0.0.1 (the holder's request); the hub checks the name is its administrator's and the device theirs and connected from this machine, then revokes every confirm key of the account and registers the new one. A LAN hub now tells an account's devices whenever a confirm key of theirs is registered or revoked (`confirm_key.added`, `confirm_key.revoked`), and `user.reset` when the administrator's is reset, each naming the device it was confirmed on (`by`, null when none); a device takes these, says them in `batolin notices`, and keeps a notice of a kind it does not know as a placeholder so the ones after it are acknowledged.
