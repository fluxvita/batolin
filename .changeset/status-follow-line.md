---
"@fluxvita/batolin": patch
---

`batolin status --follow` keeps following: on a line with nothing on it yet it says it waits instead of exiting, seats and sources that appear later are followed too, and those that go are marked gone. It exits with 130 when interrupted and 4 when the connection to the local process ends. The local protocol's `status.follow` without `seats` follows the whole line.
