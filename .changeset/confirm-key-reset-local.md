---
"@fluxvita/batolin": patch
---

Groundwork: `batolin device confirm-key reset --local` begins resetting a LAN hub's administrator's confirm key when every passphrase is forgotten. On the hub's machine, its member device gets a new confirm key under a new passphrase (asked first, or `--yes` out of a terminal: until the hub registers it the device confirms nothing); the old key file is kept, renamed `confirm-key.replaced-<time>.json`; and `confirm-key-reset.json` holds the device's id and the new public key for `batolin hub user reset --local` to come.
