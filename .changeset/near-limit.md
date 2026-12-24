---
"@fluxvita/batolin": patch
---

batolin says when the wake-ups of a line are running out, before messages stop waking sessions: from 80 % of the day's limit (`limits.line_day`) `batolin status`, `batolin doctor` and whoever sends a message are told how many are left. Once they are used up, the sender is told that the message was accepted, wakes no one, and when the first wake-up comes back. `batolin status` also says it of a seat's limit for the hour.
