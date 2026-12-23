---
"@fluxvita/batolin": patch
---

Commands that go through the hub (`device approve`, `confirm`, `line share`, `device lines add`, `device list` and others) no longer fail at once with `offline` right after the connection dropped. They have the device connect again, say that they are waiting, and go on once it is connected, within 15 seconds. A request that may already have reached the hub is never sent twice. Taking the hub over from `batolin ui`'s page waits in the same way.
