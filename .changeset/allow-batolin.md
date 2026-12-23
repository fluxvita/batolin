---
"@fluxvita/batolin": patch
---

`batolin start` and `batolin hook install` can also allow batolin's commands in a Claude Code account, so its sessions run them without asking each time. Off by default: tick it in the list, or pass `--allow-batolin`. It adds `Bash(batolin:*)` to `permissions.allow` in that account's `settings.json`; taking the hooks out takes it out again, and an entry you added yourself is left alone. A session cannot turn it on.
