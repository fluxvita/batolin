---
"@fluxvita/batolin": patch
---

`batolin send --reply-to <id>` now accepts only a message on the line that the seat was handed or sent, whether the id is given in full or short. Any other id is not found, as with `batolin reply`. Before, a whole id was taken as it was, which could reveal the sender of a message the seat never saw, or attach a reply to a message on another line.
