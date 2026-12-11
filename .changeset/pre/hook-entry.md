---
"@fluxvita/batolin": patch
---

The hooks in a person's Claude Code settings run the data directory's own entry, `<data directory>/bin/batolin`, which the local process points at the Node.js and batolin running it each time it starts: changing Node.js versions or upgrading batolin no longer needs the hooks reinstalled, and the warning about Node.js version managers is gone. `batolin hook uninstall` takes this data directory's hooks out again. `hook install` and `hook uninstall` touch only this data directory's hooks (older forms included) and do not start the local process. `batolin doctor` warns when the entry is missing or points at a batolin that is gone, of another version or in a temporary place, and about hooks still written the older way.
