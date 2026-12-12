---
"@fluxvita/batolin": patch
---

Groundwork: the cloud takes `line.rules` proposals from a device: the owner's new rules for a line, based on the rules version the device pulled (`rules_changed` when it is no longer current). The confirmation page lists the changes that may give more than before first (devices, sources, the hub, seats, wider names, higher or removed limits), then the names the new rules would release, then the other changes and both rules in full. Confirming puts the new rules in place in one transaction, unregisters the names they no longer let their holders keep, and removes the dynamic subscriptions they no longer allow.
