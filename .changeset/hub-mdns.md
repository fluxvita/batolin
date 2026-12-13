---
"@fluxvita/batolin": patch
---

Groundwork: a LAN hub is found on its network by mDNS (5.11 "发现").
- **Advertisement.** A hub with a LAN address (never one on loopback) advertises `_batolin._tcp.local` over IPv4 and IPv6. The instance is named `<network_id's first 10>-<fingerprint's first 10>`, with no text for people; the TXT has `n=<network_id>` and `f=<fingerprint's first 10>`. It answers only askers on its own network or link-local, on its chosen interface, at most once a second for the group and for each asker, never a response, and its goodbye (TTL 0) is sent before it stops.
- **Discovery.** `batolin device join --lan` without an address asks for the service from a port of its own, gathers the answers for 2 seconds, and lists the hubs found by address and fingerprint for the person to choose. The check code that follows shows a wrong choice.
- **Untrusted input.** Every packet is read with limits on size, record count, name length and compression pointers (back only), and malformed ones are dropped. Discovery keeps only instances named as their TXT says, and a bounded number of them.
