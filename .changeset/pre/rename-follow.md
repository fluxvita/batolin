---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

A session claimed by its name follows a rename: renamed to another `<line>:<seat>` it may take, it becomes that seat (the old seat keeps its name and queue), and renamed to a name without a colon it leaves its seat. A rename it cannot follow now, and a rename of a session batolin started or that became a seat by `seat register` or `seat rebind`, shows as `name_mismatch` in its state object, in `batolin status` and `batolin seat show`, and as a `doctor` warning. A session claimed before this upgrade does not follow a rename until it is claimed again (for example after `batolin seat unregister`, or when its session is resumed). A session is one seat at a time: a claim for another seat is refused with the new error `session_held`, which the adapter retries quietly.
