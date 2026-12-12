---
"@fluxvita/batolin": patch
---

Your agent can install batolin for you: the setup commands now run from a session too. `start`, `account add`, `account rm`, `account ls`, `hook install`, `hook uninstall` and `line use` run from a session (decision 0025). A session runs them as if not in a terminal (`--yes` is required), may not take in or install into a directory that does not look like an account directory or is in a git working tree, and may not `start` a batolin that `uninstall` disabled. Every change is reported to the local process before it is made (`setup` run log events); a session's change that cannot be reported is not made. `hook install` and `hook uninstall` run by a session start the local process for that. `batolin seat register <line>:<name>` registers on that line. `start` no longer takes any refusal of `line.init` for a line on the cloud.
