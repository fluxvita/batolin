---
"@fluxvita/batolin": patch
---

`batolin uninstall` stops the instances batolin started, and says which it could not. The local protocol's `local.stop` takes `instances` (the launcher stopped, then the instances batolin started stopped through their adapters, for at most 30 seconds; those left are recorded as `degraded` `instance_not_stopped`). With a `disabled` mark in the data directory nothing starts the local process by itself (exit 4; a person is told to run `batolin start`, a session only that batolin is disabled), hooks print nothing and succeed, and `batolin doctor` says so first.
