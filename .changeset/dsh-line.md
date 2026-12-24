---
"@fluxvita/batolin": patch
---

`batolin status` (and `log`, `queue`, `rules show`) run in dsh without a line no longer shows an empty `default` as if nobody were there. When the seats in the same dsh process are all on one line, it looks at that line. Otherwise it says that it cannot tell which session it runs in, and names the lines with seats.
