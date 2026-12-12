---
"@fluxvita/batolin": patch
---

`batolin ui` shows what batolin is doing, in your browser, read only. `batolin ui [--port <port>] [--no-open]`: the local web interface, read only. It listens on `127.0.0.1` only and opens the browser registered for `http` through an owner-only launcher file (the token is never in a command line), or prints the address. A one-time token (2 minutes) is exchanged for a credential kept in the tab; a second use of the token closes every session. `Host` and `Origin` are checked, every response carries `no-store` and a strict Content-Security-Policy, and only a fixed read-only list of requests reaches the local process. It shows the lines and the current line, each seat's and source's state live, the run log, a seat's queue, the accounts and their hooks, `batolin doctor`'s findings, and the rules in effect.
