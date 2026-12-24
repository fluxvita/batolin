---
"@fluxvita/batolin": patch
---

A session that was told not to send a message again yet, because it is tried once more, now always hears how that ended: also when it is not known whether the message arrived, when it waited too long and was dropped, and when the rules no longer let it through. And when a seat is unregistered while messages wait for it, their senders are told, and a `batolin wait --after` for one of them ends at once; before, nothing was said.
