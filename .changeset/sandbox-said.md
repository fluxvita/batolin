---
"@fluxvita/batolin": patch
---

A `batolin` command that a host runs in a sandbox now says so. Before, it took batolin for not running, tried to start another, and failed after 5 seconds with "the local process did not come up" or an internal error. In Antigravity, whose command line runs commands in a sandbox by default for many accounts, it also says how you can allow batolin's commands for good: `/permissions`, `command(batolin)` (business and enterprise accounts: `unsandboxed(batolin)`).
