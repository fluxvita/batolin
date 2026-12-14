---
"@fluxvita/batolin": patch
---

A command that submits a proposal on a LAN hub and offers to confirm it right there (`rules push`, `line share`, `device lines add`, `device reset-key`, …) no longer goes on waiting when you choose to leave it pending: it says how to confirm it later, when the proposal expires and that nothing changes until it is confirmed, then exits 0 (`--json`: `{"state": "pending", "proposal_id": …}`).
