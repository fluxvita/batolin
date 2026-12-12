---
"@fluxvita/batolin": patch
---

Groundwork: a device's proposals reach a LAN hub. The local process signs them for the network (`aud` `lan:<network_id>`) rather than the hub's address, which the hub refused; a LAN hub answers `proposal.submit` with no confirmation page (`confirm_url` null), and `batolin device reset-key`, `batolin uninstall --purge`, `batolin rules push`, `batolin invite create` and `batolin collaborator rm` then say to confirm with `batolin confirm <id>` on one of the person's devices.
