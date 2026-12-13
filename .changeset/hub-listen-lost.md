---
"@fluxvita/batolin": patch
---

`batolin doctor` no longer reports a hub started with `--listen 127.0.0.1` (loopback only) as having lost its LAN address. The hub now records the address it stopped listening on, and doctor's error names that address.
