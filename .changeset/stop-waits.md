---
"@fluxvita/batolin": patch
---

`batolin uninstall --purge` deletes the data directory only when it is certain that no local process runs. A local process that did not answer, or refused the connection because it was stopping, was taken for none, and its data directory could be deleted while it was still using it. `batolin start` gives an older version 25 seconds to stop, as `batolin local stop` does, instead of 15.
