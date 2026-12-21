---
"@fluxvita/batolin": patch
---

`batolin ui` takes the rest of the page's reading and changing requests (4.13): `ui.info`, `rules.read`, `primary.list` (the board's primary seats: each line's star hub, and `config.json`'s new `ui.primary`), `rules.write`, `line.use`, `account.add`, `account.remove`, `seat.start`, `seat.stop`, `seat.clear`, and `seat.enter`. `seat.enter` opens a terminal running a seat's attach command on this device (macOS Terminal, or `x-terminal-emulator` on Linux), taken only from the seat's state object, and gives the command to copy for a seat on another device. The page may also follow a seat's conversation (`seat.transcript.follow`), and one session keeps at most 4 WebSockets open.
