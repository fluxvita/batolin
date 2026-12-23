---
"@fluxvita/batolin": patch
---

batolin no longer loses `dsh` (or `claude`, `agy`) installed under fnm when a terminal window is closed. It had recorded the path through fnm's temporary directory of that window; now it records the installation's own directory. A path recorded before is corrected by itself. One that no longer exists, also because that Node.js version was removed, is looked for again, by the local process too. An executable you named with `--exe` is kept as long as it is there. `batolin start` says so, and `batolin start --exe dsh=auto` goes back to looking for one.
