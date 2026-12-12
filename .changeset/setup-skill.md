---
"@fluxvita/batolin": patch
---

batolin puts a skill in each account it takes in, so its sessions know when to use batolin. For Claude Code it is `<config dir>/skills/batolin/SKILL.md` (decision 0025), a plain file whose description says when to read it and whose body sends the agent to `batolin guide`. `start`, `account add` and `hook install` put or update it; `account rm`, `hook uninstall` and `uninstall` remove it. Only batolin's own is touched (its `batolin` frontmatter field names the version and this data directory's identifier); anything else there is left alone (`occupied`), and nothing is written through a symbolic link (`skipped`). Each directory's result has a `skill` field, and `start --json` gives each account's. `batolin doctor` warns when an account has no skill, or something else or a link is in its place, and says when it is older than the command line.
