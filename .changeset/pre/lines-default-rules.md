---
"@fluxvita/batolin": minor
---

Rules files move to `lines/<line>/rules.json` in the data directory (the old `rules/<line>.json` is no longer read). The first time a line only on this device appears (a seat declared, registered or claimed on it, or a source registered), the local process writes its complete default rules file there, so the rules in effect can be seen and changed; it never replaces a file that is there, and a failure to write it stops nothing (a `degraded` record, `rules_file_write_failed`). `batolin rules forget` writes the default file again on a line that still exists; deleting a line's directory retires it.
