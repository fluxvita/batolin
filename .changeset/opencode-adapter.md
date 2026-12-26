---
"@fluxvita/batolin": minor
---

OpenCode seats: batolin starts `opencode acp` for each batch of messages to the seat, in one session. Its rules and its protocol were tried on OpenCode 2.6.7. With a stand-in for the model, seats that only read received messages and answered them on it; seats in the other two modes did not run on it yet, and none ran with a real model.

- Turn it on with `batolin start` or `batolin account add --host opencode`. Nothing is written into OpenCode's own settings.
- Declare a seat with `batolin seat add <line>:<name> --host opencode`, with `--model` if you want one. A seat only reads unless you say otherwise: `--permission-mode edit` lets it change files in its directory, `--permission-mode full` run commands and use the network too, without asking.
- **These are rules, not isolation**: OpenCode says of its own permissions that they are not made to isolate. A seat that only reads still reads any file you can read, and can send what it reads to the seats on its line. With other people on the line it cannot answer, unless you allow it.
- Other versions of OpenCode than 2.6 are started with `--permission-mode full` only.
- An OpenCode session you open yourself cannot be a seat.

An adapter can declare `seat_socket_for: "tool"`: its seats have their own endpoint for batolin's tool, with no sandbox to let it through, on Linux too.
