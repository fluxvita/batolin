---
"@fluxvita/batolin": patch
---

A program of your own that connects to batolin's socket now has to give its process id in `hello`. Without one, or with one that is not a live process of yours, it is treated as a session and refused what only you may do, and an adapter is refused. The `batolin` commands already do this, in every released version. In Node:

`socket.write(JSON.stringify({ op: "hello", v: 1, client: { kind: "script" }, pid: process.pid }) + "\n")`

- A program that gives a credential goes on as before.
- `line.init` is the operator's only, as `batolin line init` always was. `batolin start` run by a session sets the current line and leaves the default rules file to the line's first seat.
- Do not put batolin's socket on the allow list of a host's sandbox: see "Sandboxes" in the guide.
