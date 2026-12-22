---
"@fluxvita/batolin": patch
---

A LAN hub tells its member devices when the joins waiting for approval change (`joins.changed`), and a user's other devices when the accounts one of them reported change (`accounts.changed`), at most once a second each, as it does for proposals. `local.status` gives `cloud.joins_waiting` (the joins waiting on the hub) and `cloud.inbox_rev` (bumped on each change of the proposals or joins), for `batolin ui`'s decision inbox. A device told of other devices' accounts asks for them again.
