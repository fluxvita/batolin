---
"@fluxvita/batolin": minor
---

Groundwork: `batolin mcp`, batolin's tool for a session that runs no commands, as an MCP server its host starts. With it a session sends, replies, reads a message in full, sees who is there, and reads how to use batolin. For now it is for seats batolin starts, whose adapter gives it the seat's own endpoint: OpenCode seats use it.

- `msg.get` with `as: "text"` gives a long message in parts: `offset`, `max_bytes`, and `next` in the answer. Each part is wrapped by itself.
- On a seat's own endpoint, `batolin status` no longer shows other seats as sources, nor a count of undelivered messages it was not told.
