---
"@fluxvita/batolin": patch
---

A session that waits for a seat keeps its place when batolin is stopped for a while and started again, and when its dsh connects later than another one. It could lose it without a word, and the seat then stayed empty once it was left. For 75 seconds after batolin is back, a session that is not seen yet no longer counts as closed.
