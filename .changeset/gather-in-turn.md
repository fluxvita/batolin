---
"@fluxvita/batolin": patch
---

Messages to a session that is in a turn arrive together when the turn ends, instead of interrupting it one by one. They wait two minutes at most: if the turn is still going then, or waits for a person, they go in as before. A session that is idle gets what is sent within a second and a half in one batch.
