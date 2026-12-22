---
"@fluxvita/batolin": patch
---

`batolin seat add [<line>:]<name> --host <host>` declares a seat in `config.json`, instead of writing it by hand (decision 0041).

- **Defaults:** it starts on a message, in the current directory, with the host's own command (`claude --allowedTools Bash(batolin:*)`, `agy`, or `dsh --profile batolin`) and a prompt naming the seat.
- **dsh:** a seat needs `--provider` and `--model`, which are asked for in a terminal. If its profile is not there, `seat add` offers to make it.
- **Writing:** it shows what it writes and asks once (`--yes` off a terminal), backs `config.json` up, and the seat is taken up at once. A seat declared already is written over only with `--replace`.
- **From a session:** a seat's own command, or a permission mode that skips the asking, is refused.

`batolin start` offers, unselected, to make the dsh profile `batolin` for batolin's dsh seats when dsh is taken in and that profile is not there; off a terminal, `--dsh-seat-profile` makes it.
