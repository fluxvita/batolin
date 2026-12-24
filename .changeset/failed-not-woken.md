---
"@fluxvita/batolin": patch
---

A message that could not be put into an idle session is tried again after 5 seconds, as it should be, and a message sent after one was given up goes at once. Both waited for up to about half a minute, as if the session were in a turn: a push that failed still counted as having woken it.
