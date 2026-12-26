---
"@fluxvita/batolin": minor
---

Codex seats: batolin starts `codex exec` for each batch of messages to the seat, in one session, and follows the session's record. Seats without a sandbox received messages and answered them on Codex 0.179.0 itself, with a stand-in for the model. None ran with a real model yet, and whether a sandboxed seat can answer is not verified in a real session yet. Its sandbox was tried up to Codex 0.179.0, not on a newer one yet.

- Take a Codex account in with `batolin start` or `batolin account add --host codex [<CODEX_HOME>]`. `~/.codex` is taken in only when you say so, and nothing is written into it.
- Declare a seat with `batolin seat add <line>:<name> --host codex`, with `--model` if you want one. Codex runs only in a git repository.
- **On macOS a sandboxed Codex seat is set up to reach batolin and nothing else on the network**, on an endpoint of its own. It can send what it can read, your files included, to the seats on its line; with other people on the line it cannot, unless you allow it. On Linux it receives messages and cannot answer them, but in `danger-full-access`. `batolin status` and `batolin doctor` say when a seat cannot answer, and what to do.
- **Its sandbox is what the seat declares**, not what your own Codex settings say. In `read-only` and `workspace-write` it has no network and no other writable directories, and it reads neither your rules files, what they forbid included, nor its repository's `.codex` (MCP servers, hooks). A seat with sandbox options in `start.argv` does not start.
- A seat that writes no permission mode runs in `read-only`. For as long as such a seat has an instance, no Codex session can change batolin's configuration.
