---
"@fluxvita/batolin": patch
---

A command that submits a proposal on a LAN hub and offers to confirm it right there (`rules push`, `line share`, `device lines add`, `device reset-key`, …) no longer goes on waiting when the proposal is left pending: when you choose to leave it, or when there is no terminal and no `--passphrase-file` to confirm it with (a session's command, most often). It says who confirms it, on which device, and until when, then exits 0 (`--json`: `{"state": "pending", "proposal_id": …, "confirm_by": …}`).
