---
"@fluxvita/batolin": patch
---

**A seat whose earlier session is open somewhere now waits for it to be closed, its messages queued.** Before, batolin started a new session and went on there without what was said before. `batolin status` and `batolin doctor` name the session and what to do:
- close it where it is open, and the seat goes on in it;
- give that session the seat with `batolin seat rebind`;
- give its conversation up and start a new one with `batolin seat start <seat> --new-session`.

While it waits, the seat uses none of the hour's starts, so other seats start as usual.
