---
"@fluxvita/batolin": patch
---

The local process limits how many connections it keeps at once, counted apart by who calls: 256 for your own commands, 256 for the sessions together (32 for any one seat, source or session), 32 for adapters, and 64 not answered yet, where the oldest silent one is closed for a new one. A session that goes wrong can no longer use up the room your commands need. When your own 256 are full, 4 more are kept for `batolin local status`, `local stop`, `uninstall` and `doctor`, each for one look and a stop within 30 seconds, so you can always see and stop the local process; what is refused names the processes that hold the most. A connection past a limit is refused with `limit_reached`, and none already open is cut. `batolin doctor` warns from 80% of a limit on, and `local status --json` gives the counts.
