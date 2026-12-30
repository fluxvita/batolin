---
"@fluxvita/batolin": patch
---

`batolin queue` shows a seat's queue however much waits in it. With more than 4 MiB of messages waiting it ended with "connection to the local process lost". `queue.list` now gives such a queue with the long messages shortened, marked `cut`; `batolin msg get <id>` shows one whole.
