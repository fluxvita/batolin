---
"@fluxvita/batolin": minor
---

A session in a Claude account batolin does not look in is told so when it joins, with the command for you to run (`batolin account add <directory>`). Before, it became the seat, messages to it waited, and nothing said why.

- `batolin status` and `batolin doctor` say when batolin does not find a seat's session, and what to do.
- `batolin send` and `batolin reply` say what comes next, `review: accepted, goes in once it is idle` for example, in place of the bare `review now`, which read as delivered. `--json` is as it was.
- A session that is no seat, or that joins by a name with capitals, reads what to do.
