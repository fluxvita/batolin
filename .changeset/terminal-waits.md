---
"@fluxvita/batolin": minor
---

In a terminal, batolin says what it is waiting for: whatever takes longer than a moment shows it on one line, with how long it has taken from 10 seconds on, and the line goes when it is done. That is so for batolin starting, setting up a host, the checks at the end of `batolin start`, looking for a hub and connecting to it, taking a hub over, and `batolin doctor`. `start`, `doctor` and `status` mark what failed (`✗`) and what needs you (`!`), beside the words. Nothing of this is shown to a session, to a program, or with `--json`: that output is as it was. `NO_COLOR` leaves the marks without colours.
