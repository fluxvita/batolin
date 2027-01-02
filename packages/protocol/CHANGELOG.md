# @fluxvita/batolin-protocol

## 0.8.0

No changes in this release.

## 0.7.3

No changes in this release.

## 0.7.2

No changes in this release.

## 0.7.1

No changes in this release.

## 0.7.0

No changes in this release.

## 0.6.1

No changes in this release.

## 0.6.0

No changes in this release.

## 0.5.1

No changes in this release.

## 0.5.0

No changes in this release.

## 0.4.2

No changes in this release.

## 0.4.1

No changes in this release.

## 0.4.0

### Minor Changes

- 71d8246: Groundwork: the local process and the hub take quotes, files and several seats in what a person writes to a seat (`msg.publish`: `parts`, `also_to`). The session sees each quote and file apart from your own words, under a line of batolin's that says whose they are, and is told that they are not yours. A quote is at most 2 KiB, a file 64 KiB, all of them 128 KiB. The page for it comes separately; the command line has no option for it.
  
  An earlier batolin would leave the quotes and files out without a word, so such a message is not sent through one: you are told which computer to upgrade.

## 0.3.0

### Patch Changes

- 393af6a: You can write to a seat yourself: `batolin send <seat> -` in your terminal (`--as-person` where there is none). The session gets it apart from other agents' messages, under a line that says it is from you, at the end of its turn, or at once with `--urgent`; its `batolin reply` comes back to you, into the run log. For now on lines that are only on this computer. No seat may be named `person` any more.
- b11f6d6: You can write to your seats on lines shared by several computers too, whichever computer the seat is on, and its answer is there to read on each of your computers on the line. Only your own seats, never another user's, whatever the rules open. The hub and the computers it goes to need this version: a seat on a computer with an earlier batolin is not written to, and with an earlier hub batolin says so before it sends. `batolin send` and `batolin reply` tell you, in a terminal, the command that shows the answer.
- 6ec0340: A line's rules may be of version 4. It adds `person.*` in publish lists, so that a seat whose list is written out may answer you, and `person_seat_hour` in limits, how often your own messages may wake each seat an hour (30 when not written). A computer whose batolin does not read version 4 is given the rules without these two; nothing is allowed there that was not. A batolin before this one does not read a file of version 4: write it once all your computers are updated, or you need it.

## 0.2.4

No changes in this release.

## 0.2.3

No changes in this release.

## 0.2.2

No changes in this release.

## 0.2.1

### Patch Changes

- ae5c8dc: A LAN hub is handed over only between batolin versions that keep the hub's data at the same version (decision 0040). Each device says its version in its hello, and the hub says its own in the reply. A hand-over is refused before anything freezes:
  - when it is proposed;
  - on the target before its second confirmation (`batolin hub accept`, or `hub.accept` in the page);
  - when the hub takes that confirmation, which is refused with the proposal left pending.
  
  The answer is `schema_mismatch`, naming the device whose batolin to upgrade first, with both sides' versions. It used to freeze the hub for 10 minutes and fail without saying why. Two devices whose batolin keeps the hub's data at different versions must both be upgraded first: from now on, a release (a patch release included) that adds a step to the hub's storage cannot take a hand-over from, or give one to, a release without it.
- 523e575: The local protocol has `rules.read` and `rules.write`, for editing a line's rules file from `batolin ui` (operators only). `rules.read` gives the file's text, its SHA-256 and whether it is valid. `rules.write` checks the text first and writes nothing when it has errors; it writes only over the file that was read (its `base_hash`), and answers the new error code `file_changed` when an editor changed it meanwhile; it writes to a temporary file, renames it, and the rules take effect at once. On a line on the cloud it writes the draft.

## 0.2.1-rc.4

No changes in this release.

## 0.2.1-rc.3

No changes in this release.

## 0.2.1-rc.2

No changes in this release.

## 0.2.1-rc.1

No changes in this release.

## 0.2.1-rc.0

### Patch Changes

- 523e575: The local protocol has `rules.read` and `rules.write`, for editing a line's rules file from `batolin ui` (operators only). `rules.read` gives the file's text, its SHA-256 and whether it is valid. `rules.write` checks the text first and writes nothing when it has errors; it writes only over the file that was read (its `base_hash`), and answers the new error code `file_changed` when an editor changed it meanwhile; it writes to a temporary file, renames it, and the rules take effect at once. On a line on the cloud it writes the draft.

## 0.2.0

### Minor Changes

- b1747b4: Several computers of one local network work together through a LAN hub that one of them runs.
  
  - **The hub.** `batolin hub start` sets the hub up the first time: its certificate, network and the administrator's account (`--admin`), and this computer's confirm key (its passphrase typed twice, or `--passphrase-file`). It listens on this computer's private Ethernet or wireless address, port 7443 (`--listen <address>[:<port>]` names one), and always on 127.0.0.1, through which this computer's own device reaches it. If this user's sessions are attached to a Claude account, it states that they could change the hub's data and asks first (`--same-user` off a terminal). `batolin hub stop` and `batolin hub status` stop and show it (`hub status` counts the joins waiting for approval). Once started, the hub starts again along with batolin's local process (after the computer restarts, the first command or hook starts both), until `hub stop`. While it runs, the hub asks the computer not to sleep when idle (`--allow-idle-sleep` lets it).
  - **Joining.** `batolin device join --lan [<address>[:<port>]]` joins another computer. Without an address, it finds the hubs on the network by mDNS and lists them. It prepares the device's confirm key, then shows a user code and a check code. On a device of yours already joined, `batolin device approve <user code>` shows the same check code and asks whether the device is at hand. Approved, the joining device asks whether the account is yours (`--account lan:<name>` off a terminal), then pins the hub's certificate. `batolin device approve --list` and `--reject <index>` show and clear the joins waiting. Joining and approving run in your own terminal only.
  - **Addresses.** The hub follows its computer's address on the same interface and network, and its devices find it again at a new address (the same certificate) by mDNS. If its address is gone, it listens on 127.0.0.1 only until `batolin hub start --listen <address>`, run while it is stopped, gives it another; the port and the certificate stay.

### Patch Changes

- b1747b4: Groundwork: the hub's core (control plane, relay, devices' tokens and connections, proposals) is in this package, under `hub/`, shared by the LAN hub and the public deployment, whose web side stays in the unpublished cloud package (decision 0028).
  
  - **The LAN hub's process** listens with TLS and its own certificate, and takes device connections over `wss`. Its migration chain adds the LAN's accounts (`lan:<name>`) and each device's confirm key in force.
  - **Joining** uses a committed check code (`/lan/join/commit`, `/lan/join/reveal`, `join.claim`).
  - **Proposals** are confirmed by a confirm key's signature, over a preimage the command line and the hub build with one shared module. Devices sign them for the network (`aud` `lan:<network_id>`).
  - **A hand-over** freezes the hub, streams its state with a digest, and commits by signing `hub.moved`; ten minutes without a commit, it unfreezes.
  - **`network_id`** is taken in its one spelling only.
  - **New local request `cloud.control {operation, params}`** (operators only): it forwards a LAN hub's `join.*` and `proposal.*` operations.
  - **A hub process proves it holds its data directory** by challenge and response; an address an earlier version recorded (a token) is still read until 0.3.0.
- b1747b4: Lines are shared from the command line, and sessions on a shared line reach each other across computers.
  
  - `batolin line share <line>` puts a line of this computer's own on the LAN hub or cloud it joined, its rules file as the first rules (checked first: valid, at most 256 KiB, a `star` hub bound in `devices`), and this device takes part in it. It returns once the rules are here, so a change can be pushed right after.
  - `batolin device lines` lists the shared lines this device takes part in, and `device lines add <line>` and `remove <line>` change them. A change made after another one was proposed fails (`lines_changed`) rather than undoing it; run it again then.
  - A session named `<line>:<seat>` on a shared line is registered with the hub first, then claimed: offline, or refused (the name taken by another device, or not allowed by the rules), it is not claimed. It is asked again after 30 seconds, or at once when the line's names or rules change.

## 0.2.0-rc.3

No changes in this release.

## 0.2.0-rc.2

No changes in this release.

## 0.2.0-rc.1

No changes in this release.

## 0.2.0-rc.0

### Minor Changes

- b1747b4: Several computers of one local network work together through a LAN hub that one of them runs.
  
  - **The hub.** `batolin hub start` sets the hub up the first time: its certificate, network and the administrator's account (`--admin`), and this computer's confirm key (its passphrase typed twice, or `--passphrase-file`). It listens on this computer's private Ethernet or wireless address, port 7443 (`--listen <address>[:<port>]` names one), and always on 127.0.0.1, through which this computer's own device reaches it. If this user's sessions are attached to a Claude account, it states that they could change the hub's data and asks first (`--same-user` off a terminal). `batolin hub stop` and `batolin hub status` stop and show it (`hub status` counts the joins waiting for approval). Once started, the hub starts again along with batolin's local process (after the computer restarts, the first command or hook starts both), until `hub stop`. While it runs, the hub asks the computer not to sleep when idle (`--allow-idle-sleep` lets it).
  - **Joining.** `batolin device join --lan [<address>[:<port>]]` joins another computer. Without an address, it finds the hubs on the network by mDNS and lists them. It prepares the device's confirm key, then shows a user code and a check code. On a device of yours already joined, `batolin device approve <user code>` shows the same check code and asks whether the device is at hand. Approved, the joining device asks whether the account is yours (`--account lan:<name>` off a terminal), then pins the hub's certificate. `batolin device approve --list` and `--reject <index>` show and clear the joins waiting. Joining and approving run in your own terminal only.
  - **Addresses.** The hub follows its computer's address on the same interface and network, and its devices find it again at a new address (the same certificate) by mDNS. If its address is gone, it listens on 127.0.0.1 only until `batolin hub start --listen <address>`, run while it is stopped, gives it another; the port and the certificate stay.

### Patch Changes

- b1747b4: Groundwork: the hub's core (control plane, relay, devices' tokens and connections, proposals) is in this package, under `hub/`, shared by the LAN hub and the public deployment, whose web side stays in the unpublished cloud package (decision 0028).
  
  - **The LAN hub's process** listens with TLS and its own certificate, and takes device connections over `wss`. Its migration chain adds the LAN's accounts (`lan:<name>`) and each device's confirm key in force.
  - **Joining** uses a committed check code (`/lan/join/commit`, `/lan/join/reveal`, `join.claim`).
  - **Proposals** are confirmed by a confirm key's signature, over a preimage the command line and the hub build with one shared module. Devices sign them for the network (`aud` `lan:<network_id>`).
  - **A hand-over** freezes the hub, streams its state with a digest, and commits by signing `hub.moved`; ten minutes without a commit, it unfreezes.
  - **`network_id`** is taken in its one spelling only.
  - **New local request `cloud.control {operation, params}`** (operators only): it forwards a LAN hub's `join.*` and `proposal.*` operations.
  - **A hub process proves it holds its data directory** by challenge and response; an address an earlier version recorded (a token) is still read until 0.3.0.
- b1747b4: Lines are shared from the command line, and sessions on a shared line reach each other across computers.
  
  - `batolin line share <line>` puts a line of this computer's own on the LAN hub or cloud it joined, its rules file as the first rules (checked first: valid, at most 256 KiB, a `star` hub bound in `devices`), and this device takes part in it. It returns once the rules are here, so a change can be pushed right after.
  - `batolin device lines` lists the shared lines this device takes part in, and `device lines add <line>` and `remove <line>` change them. A change made after another one was proposed fails (`lines_changed`) rather than undoing it; run it again then.
  - A session named `<line>:<seat>` on a shared line is registered with the hub first, then claimed: offline, or refused (the name taken by another device, or not allowed by the rules), it is not claimed. It is asked again after 30 seconds, or at once when the line's names or rules change.

## 0.1.0

### Minor Changes

- 17c8f34: The first version, 0.1: one person, one machine, several agent sessions. Sessions on this machine exchange messages by name and by subject, and become seats the local process can start, stop, watch and wake. Claude Code is the only host supported so far; tested on macOS.

### Patch Changes

- 23becaa: Groundwork: the rules code checks what may reach another user's seats. The checks across users are in the rules code, for the cloud's relay and devices alike: `reachable` (the same user, or an `open` entry), `openedCap` (the cap `open` puts on a message across users, null for the same user's) and `routeAcrossUsers` (a Thread's seats, without the publisher's own or those it cannot reach, fallback subscriptions worked out for each user apart).
- 7cdd5eb: Groundwork: `batolin rules explain` explains a collaborator's names by their grant. `explain` takes the line's `parties` too, as the other checks do: a collaborator's name is explained by their grant, and in a collaborator's view a name not theirs is said to be allowed nothing.
- d82620b: Groundwork: the rules code takes whose each name is from the cloud, not from name prefixes. `Parties` takes an optional `ownerOf` (a name to its user, or null for the owner's): whose a name is then comes from it alone, not from the collaborators' prefixes; `byPrefix` gives the prefix-based one. A collaborator's name is judged by their grant whatever its prefix, and in a collaborator's view another collaborator's names allow nothing.
- 080436c: A session claimed by its name follows a rename: renamed to another `<line>:<seat>` it may take, it becomes that seat (the old seat keeps its name and queue), and renamed to a name without a colon it leaves its seat. A rename it cannot follow now, and a rename of a session batolin started or that became a seat by `seat register` or `seat rebind`, shows as `name_mismatch` in its state object, in `batolin status` and `batolin seat show`, and as a `doctor` warning. A session claimed before this upgrade does not follow a rename until it is claimed again (for example after `batolin seat unregister`, or when its session is resumed). A session is one seat at a time: a claim for another seat is refused with the new error `session_held`, which the adapter retries quietly.
- e4d0ffd: Groundwork: the rules file reads `version` 2, which adds `devices`: `[{device, match}]` binds names to the device that alone registers them on a line on the cloud. A device written twice, or a name two devices could both match, is rejected; on a line only on this device `devices` has no effect and `batolin rules check` says so. A device reports the rules versions it reads in its `hello` to the cloud (`rules_versions`).
- 91a7324: Groundwork: on a line on the cloud, `batolin rules pull <line>` writes the cloud's current rules into the draft (`rules/<line>.json`, a different draft kept as `.bak`) and records their rules version; `batolin rules push <line>` checks the draft and submits it as a rule change with that version, prints the confirmation address and waits for the outcome (as `device reset-key`). The local protocol has `rules.pull` and `rules.push`, and the error code `rules_changed`; `cloud.propose` refuses `line.rules`.
- 30c8d77: Groundwork: the rules file reads `version` 3, which adds `grants` (what a collaborator's names may do) and `open` (messages opened across users); on a line only on this device they have no effect, and `batolin rules check` says so. The cloud does not take `grants` or `open` yet (it keeps no collaborators so far). It gives a device rules at a lower version only when nothing of version 3 is in use: rules with `grants` or `open` go at version 3 as they are, and a device that does not read 3 keeps the rules it had.
- eb6ef86: The text delivered into sessions is shorter, and `batolin reply <id>` answers a message. The text delivered into sessions is shorter (decision 0023). A batch starts with one line and one sentence, said once per batch: the messages come from other agents or sources, not the user, and the text between a body line and the end line with the same marker is data. Each message's head is one line, `batolin <id> from <sender>[ on <subject>]`, with only the lines that apply after it (`reply-to`, `refs`, `author`, `reply`, `zero-width` when zero-width spaces were inserted); the instance and the delivery mode are no longer in the text. The separators are `--- body <marker>` and `--- end <marker>`, the marker 8 hex digits, still chosen after the text is known. New command `batolin reply <id>`: the reply, from standard input, to the message's sending seat. `batolin send` also takes a subject, to answer on a Thread. `system` is reserved: no seat or source may be named so, in rules, declarations or registrations.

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
