---
"@fluxvita/batolin": patch
---

Sharing a line that is in use no longer breaks it. After `batolin line share` or `batolin device lines add`, the sessions already on that line could not send to each other (`unknown_name`), and their subscriptions were lost, until each was renamed or opened again. Now this device registers the names of the seats in use on the hub itself; their sessions, queues and subscriptions stay as they are. While a name is on its way, sending answers `not_registered` with `pending: true`: a retry soon works. If the hub refuses a name (another device has it, or the rules do not allow it), its session is told why and stops being that seat, and the senders of messages it had not finished are told too.
