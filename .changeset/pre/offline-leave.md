---
"@fluxvita/batolin": patch
---

`batolin device lines remove <line>` takes effect on this device at once, with no passphrase and whether or not the hub is there. The device stops taking part in the line here, releasing its seats, names, subscriptions, wildcard prefixes and remote follows there, and keeps a note of it in `~/.batolin/leaving.json`. It tells the hub at once, or first thing once it reaches it, with the new `device.lines.leave`. Until the hub has it, what the hub says of the line does not take the device back, and a message of that line from the hub is refused (`not_joined`), never delivered to a line of the same name on this device. `device lines add` of that line waits until then. `device lines add` is unchanged: it is still a proposal you confirm.
