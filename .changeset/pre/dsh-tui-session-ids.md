---
"@fluxvita/batolin": patch
---

Sessions you open in dsh-tui (or through ACP) are claimed again when titled `<line>:<seat>`. Their ids are bare UUIDs, and batolin only took the `session-<uuid>` ids of the sessions it starts itself.
- batolin's dsh plugin now also reports the sessions already open when it starts.
- The adapter's log says when a plugin connects, and when a session's id is left out.
