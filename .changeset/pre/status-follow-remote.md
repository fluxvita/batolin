---
"@fluxvita/batolin": patch
---

Groundwork: on a line on the cloud, `batolin status --follow` (and the local protocol's `status.follow` without `seats`) also follows the seats and sources of other devices: their states on the cloud streams the local process shares with the synthesized `$sys.seat` (32 in all; beyond that a seat shows as unknown and is listed in `remote_follow_dropped`), unknown while offline, and gone when released or when this device leaves the line.
