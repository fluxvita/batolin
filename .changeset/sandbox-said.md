---
"@fluxvita/batolin": patch
---

A `batolin` command that a host runs in a sandbox now says so. Before, it took batolin for not running, tried to start another, and failed after 5 seconds with "the local process did not come up" or an internal error. In Antigravity, whose command line runs commands in a sandbox by default for many accounts, it also says what to do: run it again outside the sandbox, which `agy` in its `auto` mode may do by itself; to have it run there at once, allow `command(batolin)` with `/permissions`.
