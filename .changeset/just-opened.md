---
"@fluxvita/batolin": patch
---

A message to be delivered as `turn` that waited for a closed Claude Code session is no longer pushed the moment the session is opened again, where it could be lost: it goes in with the first thing written there. A session that comes back to its seat is told how many messages may not have reached it, and how to read them (#1154).
