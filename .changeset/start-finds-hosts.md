---
"@fluxvita/batolin": patch
---

`batolin start` finds Claude Code, Antigravity and dsh even when they are not first on your `PATH`, and puts batolin's dsh plugin into the dsh profiles you choose.
- For each host it looks in fixed places only: every entry of `PATH`; the global bin of each Node install (fnm, nvm, Volta, Homebrew, the system's); `~/.local/bin`; and the host's own install directory (dsh's `~/.local/share/dsh/bin`).
- It runs each file named as the host with `--version`, and uses the first whose version batolin takes. It says which one and why (for example, the first dsh on `PATH` is 0.2 and batolin needs 0.3).
- The one used is recorded in `~/.batolin/hosts.json`, and batolin runs that one from then on.
- `--exe <host>=<path>` (`--dsh <path>` for dsh) names one to check instead.
- `start` also lists the Claude Code and dsh accounts set in its own environment (`CLAUDE_CONFIG_DIR`, `DSH_HOME`) and those your running sessions use. It reads only those variables of the running sessions.
- Once dsh is taken in, `start` lists its profiles and puts the plugin into those you choose. With `--yes`, it puts the plugin only into those named with `--dsh-profile <name>`.
- The dsh that put the plugin into a profile is recorded. `account rm` and `uninstall` use it first to take the plugin out.
- A session cannot name the program batolin runs (`--exe`, `--dsh`), and `hosts.json` is written only after you have made your choice in `start`.
