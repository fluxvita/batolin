---
"@fluxvita/batolin": patch
---

A seat that batolin started read-only (`plan` in Claude Code, `read-only` in dsh) can no longer change batolin's own configuration, and neither can a caller of which nothing tells where it comes from. Refused are taking accounts in or out, `line use`, stopping the local process, and the setup commands that record what they change (`start`, `hook install`).

- For as long as a read-only dsh seat has an instance, an idle one too, no dsh session you open yourself can change batolin's configuration either: batolin cannot tell which session a command is in. Do it in a terminal of your own. `batolin seat add` says so before it asks.
- When this computer's processes cannot be read, your own commands of these are refused until they can be; the message says what to do.
- `batolin start` stops at once on a computer without `ps`.
- `batolin doctor` warns of a Claude Code seat whose `--permission-mode` is in `start.argv` only: write it as `start.permission_mode`.
- An adapter may declare `read_only_permission_modes`.
