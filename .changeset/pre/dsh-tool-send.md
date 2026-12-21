---
"@fluxvita/batolin": patch
---

A dsh session you opened and titled `<line>:<seat>` can now send messages as that seat, not only receive them. batolin's dsh plugin gives the model a `batolin` tool, with three actions: `send` to a seat or subject, `reply` to a message received, and `status`. Messages sent through it count as the seat's own, under the same rules and limits. dsh says which session called, so the model cannot send as another session. Run `batolin account add --host dsh --profile <name>` again to update the plugin in a profile it is already in.
