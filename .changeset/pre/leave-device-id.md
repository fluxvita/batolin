---
"@fluxvita/batolin": patch
---

`batolin device lines remove` says why when the leave cannot be recorded because this device's id cannot be read from `cloud.json` at the moment; it used to say only that the device had not joined a hub. Leaves already recorded then wait instead of seeming gone, and `batolin doctor` and `local.status` (`cloud.leaving_problem`) say so.
