# @fluxvita/batolin

## 0.1.0-rc.1

### Patch Changes

- 99c4376: The package also installs `btl`, a short name for `batolin` (the same command). What batolin writes itself (the guide, session hints, the hooks it installs) still says `batolin`.
- e4283dc: `batolin hook install` installs the hook for every account batolin looks for sessions in: the command's own Claude configuration directory and those `config.json` lists in `adapters.claude-code` (`env` and `scan`). It lists each directory first and asks once, Enter installing them all; each directory is backed up and written on its own, and the result is summed up per directory (`--json`: one item each). `--config-dir` can be given more than once to install into those directories only. `batolin doctor` checks the hook in each of these directories, and `local.status` gives `configured_accounts`.
- 7e8a68e: `batolin status --follow` keeps following: on a line with nothing on it yet it says it waits instead of exiting, seats and sources that appear later are followed too, and those that go are marked gone. It exits with 130 when interrupted and 4 when the connection to the local process ends. The local protocol's `status.follow` without `seats` follows the whole line.
- @fluxvita/batolin-protocol@0.1.0-rc.1

## 0.1.0-rc.0

### Minor Changes

- 17c8f34: The first version, 0.1: one person, one machine, several agent sessions. Sessions on this machine exchange messages by name and by subject, and become seats the local process can start, stop, watch and wake. Claude Code is the only host supported so far; tested on macOS.

### Patch Changes

- ffd8168: `batolin hook print` and `hook install`, finding no `batolin` on PATH, now say to install it with npm first (`npm install --global @fluxvita/batolin@next`), and from a checkout second.
- Updated dependencies [17c8f34]
  - @fluxvita/batolin-protocol@0.1.0-rc.0
