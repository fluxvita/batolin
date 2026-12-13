---
"@fluxvita/batolin": patch
---

Groundwork: on a LAN hub, `batolin rules push` and `batolin device reset-key` confirm the proposal they submitted right there when this device's account may confirm it (4.13): its page shown, then the person's choice in a terminal, or a confirmation with `--passphrase-file` out of one. When another account confirms it, or out of a terminal with no passphrase file, they say to run `batolin confirm <id>` and wait as before. A public deployment's proposals are confirmed on its page, as before.

A LAN hub's reply to `proposal.submit` says who confirms the proposal now (`confirm_by`: the account, on any of its devices or on the one named), and the command says it when this account does not confirm it.

After a hand-over's first confirmation, the hub's reply to `proposal.confirm` names who confirms next (the target device), and `batolin confirm` says it (run `batolin hub accept` there) rather than reporting a failure.
