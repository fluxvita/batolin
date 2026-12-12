---
"@fluxvita/batolin": patch
---

Groundwork: a hub process (the public deployment's and a LAN hub's) proves it holds its data directory by challenge and response, never by a token it gives out. `/healthz` answers `{"ok":true}` to anyone; asked with a nonce, it answers its pid and an HMAC of the nonce and pid under a key recorded in the data directory (the owner's only, new at every start), which another process of the same user checks. A LAN hub's status endpoint takes a request authorized the same way (a MAC over the method, the path, a time and a nonce, each nonce once). An address recorded by an earlier version (a token) is still read when judging the lock, until 0.3.0.
