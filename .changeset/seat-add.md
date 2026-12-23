---
"@fluxvita/batolin": patch
---

`batolin seat add [<line>:]<name> --host <host>` declares a seat in `config.json`, instead of writing it by hand (decision 0041).

- **Defaults:** it starts on a message, in the current directory, with the host's own command (`claude --allowedTools Bash(batolin:*)`, `agy`, or `dsh --profile batolin`) and a prompt naming the seat.
- **dsh:** a seat needs `--provider` and `--model`, which are asked for in a terminal. If its profile is not there, `seat add` offers to make it.
- **Writing:** it shows what it writes and asks once (`--yes` off a terminal), backs `config.json` up, and the seat is taken up at once. A seat declared already is written over only with `--replace`.
- **From a session:** it declares only a seat no stronger than itself. It may give the name, line, host, directory, prompt (at most 8 KiB), `--run on_message` or `manual`, an account directory, and dsh's provider, model and profile. A command of its own, a permission mode that skips the asking, other environment variables, `--run always` and `--replace` are refused; a Claude Code seat it declares starts without `--allowedTools`.

`batolin start` offers, unselected, to make the dsh profile `batolin` for batolin's dsh seats when dsh is taken in and that profile is not there; off a terminal, `--dsh-seat-profile` makes it.
