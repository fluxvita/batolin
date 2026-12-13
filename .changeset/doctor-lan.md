---
"@fluxvita/batolin": patch
---

`batolin doctor` checks a LAN hub.

On a device of a LAN hub:
- the hub not online is a warning, with when the device last connected to that hub (kept across restarts; not carried over to a hub joined later) and where; after 7 days or more it adds how to join again if the hub was handed over meanwhile;
- the administrator's confirm key reset on the hub's machine (a `user.reset` notice, for 7 days) is a warning;
- two hubs advertising its network over mDNS is a warning (looked for in parallel with the other checks); mDNS that cannot be used is an info.

On the hub's machine:
- the hub enabled but not running is an error;
- the same operating system user with a host account attached is a warning;
- idle sleep not held off is an info, with the reason;
- its LAN address lost is an error, pointing at `batolin hub start --listen`.

A device revoked, or offline longer than its deployment allows, is told to join a LAN hub again with `batolin device join --lan <host>[:<port>]`.

Run from a session, doctor does not check the hub's machine (it says so, as an info): the hub commands are operators' only.

`local.status`'s `cloud` gives `mode`, `last_connected_at` and `user_reset_at`.
