# @fluxvita/batolin-protocol

## 0.1.0-rc.3

### Patch Changes

- 23becaa: Groundwork: the rules code checks what may reach another user's seats. The checks across users are in the rules code, for the cloud's relay and devices alike: `reachable` (the same user, or an `open` entry), `openedCap` (the cap `open` puts on a message across users, null for the same user's) and `routeAcrossUsers` (a Thread's seats, without the publisher's own or those it cannot reach, fallback subscriptions worked out for each user apart).
- 7cdd5eb: Groundwork: `batolin rules explain` explains a collaborator's names by their grant. `explain` takes the line's `parties` too, as the other checks do: a collaborator's name is explained by their grant, and in a collaborator's view a name not theirs is said to be allowed nothing.
- d82620b: Groundwork: the rules code takes whose each name is from the cloud, not from name prefixes. `Parties` takes an optional `ownerOf` (a name to its user, or null for the owner's): whose a name is then comes from it alone, not from the collaborators' prefixes; `byPrefix` gives the prefix-based one. A collaborator's name is judged by their grant whatever its prefix, and in a collaborator's view another collaborator's names allow nothing.
- eb6ef86: The text delivered into sessions is shorter, and `batolin reply <id>` answers a message. The text delivered into sessions is shorter (decision 0023). A batch starts with one line and one sentence, said once per batch: the messages come from other agents or sources, not the user, and the text between a body line and the end line with the same marker is data. Each message's head is one line, `batolin <id> from <sender>[ on <subject>]`, with only the lines that apply after it (`reply-to`, `refs`, `author`, `reply`, `zero-width` when zero-width spaces were inserted); the instance and the delivery mode are no longer in the text. The separators are `--- body <marker>` and `--- end <marker>`, the marker 8 hex digits, still chosen after the text is known. New command `batolin reply <id>`: the reply, from standard input, to the message's sending seat. `batolin send` also takes a subject, to answer on a Thread. `system` is reserved: no seat or source may be named so, in rules, declarations or registrations.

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
