---
"@fluxvita/batolin": patch
---

Groundwork: the hub's core moves into this package, under `hub/` (decision 0028): the control plane, the relay, devices' tokens and connection, proposals and the core's database schema, moved from the cloud package as they were. It is not used by anything of this version yet; the public deployment's web side (logins, passkeys, pages) stays in the cloud package, which is not published.
