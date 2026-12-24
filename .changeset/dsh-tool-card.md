---
"@fluxvita/batolin": patch
---

In dsh-tui, a message sent with the `batolin` tool is shown as `batolin · send → <seat>` with its text, and a reply as `batolin · reply → <seat>`, like the messages received. It used to be shown as the tool's raw arguments. What the model gives and gets is unchanged. To see it, update the plugin in your profile with `batolin account add --host dsh --profile <name>`, then restart dsh-tui.
