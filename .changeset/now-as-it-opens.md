---
"@fluxvita/batolin": patch
---

A message that goes at once (`now`, or urgent) is no longer pushed in the first 5 seconds after a Claude Code session came to its seat, unless somebody has written there: some hosts take it then and it does not get into the conversation. That makes a loss less likely; it is not ruled out. `batolin queue` says when a message waits for that, or for the first thing written in the session, and `batolin status` when something waits for the latter (#1154).
