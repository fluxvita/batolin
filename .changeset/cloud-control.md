---
"@fluxvita/batolin": patch
---

Groundwork: the local process forwards a LAN hub's join and confirmation operations for the command line. New local request `cloud.control {op, params}` (operators only): `join.list`, `join.reject`, `join.claim`, `proposal.list`, `proposal.show`, `proposal.challenge`, `proposal.confirm` and `proposal.reject` go on the local process's control channel as given and the hub's reply comes back as it is; anything else, and everything on a device joined to the public cloud, is `not_allowed`. A confirm or reject whose challenge was given on an earlier control connection is refused (`bad_request`) without being forwarded. `cloud.json` takes `mode` (`cloud` or `lan`).
