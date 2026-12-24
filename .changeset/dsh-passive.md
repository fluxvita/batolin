---
"@fluxvita/batolin": patch
---

A dsh seat now gets the messages that are not meant to wake it: those on Threads, those sent with `--deliver passive`, and batolin's own notices, such as which seat a session is, or a message that could not be delivered. They were held for ever. They come with the next message that wakes the seat; a turn you begin yourself in dsh does not bring them.
