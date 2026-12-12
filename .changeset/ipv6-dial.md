---
"@fluxvita/batolin": patch
---

A device whose LAN hub is on an IPv6 address now opens its device connection to it: the WebSocket was dialled with the address's URL brackets (`[::1]`), which is no host to connect to, so its TLS connection was never made.
