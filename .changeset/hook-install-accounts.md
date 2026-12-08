---
"@fluxvita/batolin": patch
---

`batolin hook install` installs the hook for every account batolin looks for sessions in: the command's own Claude configuration directory and those `config.json` lists in `adapters.claude-code` (`env` and `scan`). It lists each directory first and asks once, Enter installing them all; each directory is backed up and written on its own, and the result is summed up per directory (`--json`: one item each). `--config-dir` can be given more than once to install into those directories only. `batolin doctor` checks the hook in each of these directories, and `local.status` gives `configured_accounts`.
