---
"@fluxvita/batolin": patch
---

Changing the computer's time zone no longer makes running sessions unknown to batolin. A process's start time, which tells it from a later one with the same id, was read in the local time zone: after a change of zone (travelling with a laptop) or of summer time, a seat could be taken for ended, and a command in a session for one you typed yourself. Sessions that run through the upgrade stay recognised.
