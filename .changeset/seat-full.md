---
"@fluxvita/batolin": patch
---

`doctor` says when a seat has eight batches of messages it has not finished: nothing more is sent to it until one is. A message whose write to a Claude Code session broke off halfway is now shown as unconfirmed, and its sender's `wait --after` ends with that; before, it stayed handed over until the session's turn or its end.
