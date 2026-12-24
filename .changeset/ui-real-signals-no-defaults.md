---
"@fluxvita/batolin": patch
---

`batolin ui` now displays only measured account quota and context readings reported by the local process, and shows the level in words or `unreported` with no progress bar whenever no percentage has been read. Account percentages and their observation timestamp come from `local.status.accounts[].quota` and `remote_accounts[].quota`, seat quota limits and context usage read the real `signals.quota_level` and `signals.context.used_percent` fields (triggering the "Quota reached" and high-context warnings reliably), unknown accounts are no longer guessed as `~/.claude`, `~/.codex`, or `~/.dsh`, and blocked seats without an explicit priority are no longer labelled `P1`.
