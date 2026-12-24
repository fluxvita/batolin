---
"@fluxvita/batolin": patch
---

A message a session cannot take for a moment is no longer given up at once. batolin tries it again after 5 seconds, then after 30; the three attempts used to follow one another within a fraction of a second. Later messages to that session wait with it, so the order is kept.
