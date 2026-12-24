---
"@fluxvita/batolin": patch
---

A conversation in an open `agy` window can handle batolin's messages right there, where you see them, instead of in an `agy` of its own that the window does not show. Tell it to wait for batolin's messages in this window: it runs `batolin join <line>:<name> --listen`, or `batolin listen`, in the background, and `batolin reply <id> --listen` answers and waits again. It is off until you ask for it, as each message that needs no answer costs one more model call. When a message is not taken in the window within 15 seconds, it is handled as before.
