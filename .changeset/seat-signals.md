---
"@fluxvita/batolin": patch
---

A seat's state object has `signals`, for deciding whether to switch or hand over a session:
- `question`: what it waits for a person to answer, with its text and options (cut to 200 characters each);
- `context`: how much of its context window is used, from the status line;
- `background`: its background tasks by type, at the end of each turn;
- `quota_level`: its account's quota level.

Each is unknown until read, never 0, and unknown again after the local process restarts. An account's quota is kept for the account, from a seat's status line (`rate_limits`) or an adapter (`adapter.quota`, Antigravity's `agy usage`), and `local.status`'s `accounts` and `batolin account ls` show it. A question clears when its tool call ends, and at the latest when the turn ends. While any question waits, `~/.batolin/question-pending` exists, so that the hook run after each tool call can skip starting batolin when nothing waits. A field the local process does not know in a seat's `observed` is now dropped instead of refusing the whole report.
