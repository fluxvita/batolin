---
"@fluxvita/batolin": minor
---

OpenCode seats: batolin starts `opencode acp` for each batch of messages to the seat, in one session. Its rules and its protocol were tried on OpenCode 2.6.7. A seat that only reads was tried once with a real model: it got messages, answered them, and went on with the same session. Seats in the other two modes did not run on it yet.

- Turn it on with `batolin start` or `batolin account add --host opencode`. Nothing is written into OpenCode's own settings.
- Declare a seat with `batolin seat add <line>:<name> --host opencode`, with `--model` if you want one. A seat only reads unless you say otherwise: `--permission-mode edit` lets it change files in its directory, `--permission-mode full` run commands and use the network too, without asking.
- **These are rules, not isolation**: OpenCode says of its own permissions that they are not made to isolate. A seat that only reads still reads any file you can read, and can send what it reads to the seats on its line. With other people on the line it cannot answer, unless you allow it.
- Log in to OpenCode with a provider's key, as by `opencode auth login opencode-go`. While it is logged in to an OpenCode account, or to a server that gives it settings, only seats with `--permission-mode full` are started: for the others log out of that first, which logs your own OpenCode out too. `batolin status` says so.
- Other versions of OpenCode than 2.6 are started with `--permission-mode full` only.
- An OpenCode session you open yourself cannot be a seat.

An adapter can declare `seat_socket_for: "tool"`: its seats have their own endpoint for batolin's tool, with no sandbox to let it through, on Linux too.
