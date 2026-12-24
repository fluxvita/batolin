---
"@fluxvita/batolin": minor
---

A seat whose host's sandbox keeps it from batolin can have an endpoint of its own: one socket for each launch, on which its session is that seat and nobody else, whatever it says of itself. It sends and reads its messages there and sees who is around; it cannot declare seats, change lines or rules, stop batolin or read the run log.

- On a line with other people on it there is none unless the seat's `start.options` say `"batolin_socket": "allow"`; when somebody joins, it is closed at once and the session is told. `deny` never gives it one.
- An adapter declares the modes this is for as `seat_socket_modes`, and gets the endpoint in `launch` as `seat_socket`, or `null` with the reason in `reply_blocked`. No adapter that comes with this version uses it yet but Codex's.
- macOS only for now.
