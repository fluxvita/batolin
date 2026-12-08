# @fluxvita/batolin

## 0.1.0-rc.0

### Minor Changes

- 17c8f34: The first version, 0.1: one person, one machine, several agent sessions. Sessions on this machine exchange messages by name and by subject, and become seats the local process can start, stop, watch and wake. Claude Code is the only host supported so far; tested on macOS.

### Patch Changes

- ffd8168: `batolin hook print` and `hook install`, finding no `batolin` on PATH, now say to install it with npm first (`npm install --global @fluxvita/batolin@next`), and from a checkout second.
- Updated dependencies [17c8f34]
  - @fluxvita/batolin-protocol@0.1.0-rc.0
