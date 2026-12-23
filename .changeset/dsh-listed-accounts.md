---
"@fluxvita/batolin": patch
---

`batolin doctor` no longer warns that the dsh adapter cannot list an account's sessions when batolin simply has no session of its own there.
- A dsh session you opened keeps its seat while dsh is closed or batolin's plugin reconnects, and while the disk its account is on is away. The seat is freed once the session is deleted.
- Messages sent to it meanwhile wait, also over a restart or an upgrade of batolin, and arrive once you open the session in dsh again. They used to be given up after a few tries.
- A message dsh took and never confirmed is marked unconfirmed at once, and its sender's `wait --after` says so. It is not sent again, since it may be in the session.
