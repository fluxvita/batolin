---
"@fluxvita/batolin": minor
---

Codex seats: batolin starts `codex exec` for each batch of messages to the seat, in one session, and follows the session's record. This is built from Codex 0.179.0's source and tested against a stand-in; few of its points have been seen on a real Codex yet.

- Take a Codex account in with `batolin start` or `batolin account add --host codex [<CODEX_HOME>]`. `~/.codex` is taken in only when you say so, and nothing is written into it.
- Declare a seat with `batolin seat add <line>:<name> --host codex`, with `--model` if you want one. Codex runs only in a git repository.
- **A Codex seat receives messages and cannot answer them**, unless it runs in `danger-full-access`: Codex's sandbox keeps its commands from batolin. `batolin status` and `batolin doctor` say so.
- A seat that writes no permission mode runs in `read-only`, whatever your own Codex settings say. For as long as such a seat has an instance, no Codex session can change batolin's configuration.
