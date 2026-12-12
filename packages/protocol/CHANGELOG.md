# @fluxvita/batolin-protocol

## 0.1.0-rc.2

### Patch Changes

- 080436c: A session claimed by its name follows a rename: renamed to another `<line>:<seat>` it may take, it becomes that seat (the old seat keeps its name and queue), and renamed to a name without a colon it leaves its seat. A rename it cannot follow now, and a rename of a session batolin started or that became a seat by `seat register` or `seat rebind`, shows as `name_mismatch` in its state object, in `batolin status` and `batolin seat show`, and as a `doctor` warning. A session claimed before this upgrade does not follow a rename until it is claimed again (for example after `batolin seat unregister`, or when its session is resumed). A session is one seat at a time: a claim for another seat is refused with the new error `session_held`, which the adapter retries quietly.
- e4d0ffd: The rules file reads `version` 2, which adds `devices`: `[{device, match}]` binds names to the device that alone registers them on a line on the cloud. A device written twice, or a name two devices could both match, is rejected; on a line only on this device `devices` has no effect and `batolin rules check` says so. A device reports the rules versions it reads in its `hello` to the cloud (`rules_versions`).
- 91a7324: On a line on the cloud, `batolin rules pull <line>` writes the cloud's current rules into the draft (`rules/<line>.json`, a different draft kept as `.bak`) and records their rules version; `batolin rules push <line>` checks the draft and submits it as a rule change with that version, prints the confirmation address and waits for the outcome (as `device reset-key`). The local protocol has `rules.pull` and `rules.push`, and the error code `rules_changed`; `cloud.propose` refuses `line.rules`.
- 30c8d77: The rules file reads `version` 3, which adds `grants` (what a collaborator's names may do) and `open` (messages opened across users); on a line only on this device they have no effect, and `batolin rules check` says so. The cloud does not take `grants` or `open` yet (it keeps no collaborators so far). It gives a device rules at a lower version only when nothing of version 3 is in use: rules with `grants` or `open` go at version 3 as they are, and a device that does not read 3 keeps the rules it had.

## 0.1.0-rc.1

No changes in this release.

## 0.1.0-rc.0

### Minor Changes

- 17c8f34: The first version, 0.1: one person, one machine, several agent sessions. Sessions on this machine exchange messages by name and by subject, and become seats the local process can start, stop, watch and wake. Claude Code is the only host supported so far; tested on macOS.
