---
"@fluxvita/batolin": patch
---

Antigravity as a host, besides Claude Code.

- **Taking it in.** `batolin account add --host antigravity`, or choosing Antigravity in `batolin start`, turns it on and puts batolin's plugin into `~/.gemini/config/plugins/batolin/`, which the Antigravity app and its CLI (`agy`) both load. If the plugin cannot be put in place (Antigravity never opened on this machine, say), nothing changes: it says why and exits 1. `account rm --host antigravity` and `batolin uninstall` take the plugin out and turn it off, which ends its seats' instances. `account ls --host antigravity` and `batolin doctor` show where it stands. `batolin start --yes` never turns it on.
- **Seats.** A conversation titled `<line>:<seat>`, or one whose agent runs `batolin seat register`, is taken for that seat, as a Claude Code session named so is. A conversation gets a line pointing at `batolin guide` when it starts, and the messages waiting for its seat at the start of each turn. Its seat shows working while the conversation runs or work remains in the background, and idle once neither does.
- **Started and woken on the CLI.** A seat declared with `"kind": "antigravity"` is started on `agy`, its `start.prompt` given on standard input. A message that should wake it runs one `agy` turn on the same conversation, the messages on that run's standard input, never on its command line. Conversations in the app cannot be woken: they take messages at the start of their next turn. Between turns nothing of the seat runs, so it does not count towards `max_instances`. `batolin seat show` gives `agy --conversation=<id>` to open it.
- **`adapters.<host>.claim`** in `config.json`: `"named"` (the default) also claims the sessions and conversations a person names `<line>:<seat>`. `"launched"` takes only the instances batolin started. Use it when trying batolin on a host's real data.
- A local process started from inside an Antigravity conversation does not keep that conversation's variables, the credential of the app's local interface among them, so the adapters it starts never inherit them.
- `batolin uninstall --json` prints one JSON document.
- For adapter authors: an adapter can declare a host whose conversations run one turn per process (`instances: per_batch`), and a host with a single login (`accounts: single`).
