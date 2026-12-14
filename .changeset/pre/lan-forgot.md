---
"@fluxvita/batolin": patch
---

The LAN hub's administrator, having forgotten every passphrase, resets their confirm key on the hub's computer.

`batolin device confirm-key reset --local` gives this computer's device a new confirm key under a new passphrase (it asks first; `--yes` off a terminal) and writes a reset file. `batolin hub user reset <name> --local --key <file>`, run by the owner of the hub's data directory while the hub runs, registers it. The hub checks that the name is the administrator's and the device theirs, connected from this computer. The administrator's other devices are told, and `batolin doctor` shows it there for 7 days. A LAN hub also tells an account's devices whenever one of their confirm keys is registered or revoked, with the device it was confirmed on; the next command run on each of them prints it.
