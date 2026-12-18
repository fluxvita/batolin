---
"@fluxvita/batolin": patch
---

batolin can start Antigravity seats and wake their conversations. A seat declared with `"kind": "antigravity"` is started on Antigravity's CLI (`agy`), its `start.prompt` given on standard input, and messages that should wake it go in, one batch per `agy` run, on that run's standard input: never on the command line, where other processes could read them. Conversations in the Antigravity app take messages at the start of their next turn. Between batches nothing of the seat runs, so it does not count towards `max_instances`, and `batolin seat show` gives `agy --conversation=<id>` to open it.

`adapters.<host>.claim` in `config.json` sets what a host's adapter takes over: `"named"` (the default) also claims the sessions a person names `<line>:<seat>`; `"launched"` takes only the instances batolin started, and a person's sessions are not seen. Use `"launched"` when testing batolin on a host's real data.
