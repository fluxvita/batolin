---
"@fluxvita/batolin": patch
---

`batolin ui`'s board shows a line as soon as it appears on the device or is removed, instead of up to 5 seconds later. This includes a line this device joined on the cloud while no seat of it is here. `batolin line ls` lists such a line too, with its counts at 0. `line.list` gives each line `local` (it exists here) and `joined` (this device takes part in it on the cloud). The run log's line events follow the same set: joining a line writes `appeared`, and leaving one with nothing of it here writes `removed`. A board that follows every line learns of changes from these events. It looks at the device's lines every 5 seconds only while it cannot follow them.
