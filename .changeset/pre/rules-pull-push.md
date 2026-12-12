---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

Groundwork: on a line on the cloud, `batolin rules pull <line>` writes the cloud's current rules into the draft (`rules/<line>.json`, a different draft kept as `.bak`) and records their rules version; `batolin rules push <line>` checks the draft and submits it as a rule change with that version, prints the confirmation address and waits for the outcome (as `device reset-key`). The local protocol has `rules.pull` and `rules.push`, and the error code `rules_changed`; `cloud.propose` refuses `line.rules`.
