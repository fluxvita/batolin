---
"@fluxvita/batolin": patch
---

The local process limits how many connections it keeps at once, counted apart by who calls: 256 for your own commands, 256 for the sessions together (32 for any one seat, source or session), 32 for adapters, and 64 not answered yet, where the oldest silent one is closed for a new one. A session that goes wrong can no longer use up the room your commands need. A connection past a limit is refused with `limit_reached`, and none already open is cut. `batolin doctor` warns from 80% of a limit on, and `local status --json` gives the counts.
