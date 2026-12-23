---
"@fluxvita/batolin": patch
---

`batolin hub start` starts this computer's local process when it is not running and waits up to 5 seconds for it to be connected to the hub, so that `device approve` or `line share` right after it does not fail with `offline`. When the connection to the old hub goes before it answers the last step of `batolin hub accept`, the error now says what to do: run `batolin hub accept` again on the same computer, which finishes the hand-over. Run again right away, it has the device connect again at once and waits up to 15 seconds for that, instead of failing with `offline` once more.
