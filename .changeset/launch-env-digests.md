---
"@fluxvita/batolin": patch
---

batolin no longer keeps the values of a seat's `start.env` in its records of launches: the variables' names, with a salted digest of each value. What older versions kept is taken out as this version first starts, and cleared from `local.db` shortly after, which writes the file anew: it needs twice its size free on the disk for that, and `batolin doctor` says when it could not be done. The values stay in `config.json`, in `config.json.bak`, and for a Claude Code seat in the settings file of its session.

A Codex, OpenCode, dsh or Antigravity seat whose `start.env` was changed begins a new conversation once batolin is started again. It used to go on in the old one with the values from before.
