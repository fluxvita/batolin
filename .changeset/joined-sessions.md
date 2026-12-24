---
"@fluxvita/batolin": patch
---

**A session you gave a seat, or that registered itself as one, is that seat again when you close it and open it again** (`batolin seat rebind`, `batolin seat register`). Before, only a session named `<line>:<seat>` came back. While another session has the seat, it waits and takes it next. It does not come back once another session has taken the seat in the meantime, after 90 days, or to a seat unregistered since. `batolin status` and `batolin doctor` say which sessions are not back in their seat, why, and how to give it to them again; a Claude Code session opened again is told so at its start.
