---
"@fluxvita/batolin": patch
---

A dsh session can mark a message urgent: the `batolin` tool takes `urgent` for send and reply, as `batolin send --urgent` does. The sessions a person opens in dsh have only the tool to send with, so they could not. The plugin is written anew by `batolin start` after the update, and a dsh that is open uses it once it is restarted.
