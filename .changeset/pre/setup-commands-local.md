---
"@fluxvita/batolin": patch
---

The run log records every change a setup command makes, and who made it. This is the local process side of letting a session's agent install batolin (decision 0025). Sessions may use `line.use`, `account.add`, `account.remove` and `line.init`. A session's `local.stop` is accepted only when its command line reports a newer version than the local process, without `instances`, and the local process records it. New request `setup.record`: a setup command reports each change before making it (and any that failed), and the local process writes a `setup` run log event naming the caller as the connection was identified. An operator sees every setup event; a seat or a session only its own. The data directory gets an identifier (`<data directory>/id`, 16 random hexadecimal characters) for the skill to come.
