---
"@fluxvita/batolin": patch
---

Groundwork: `batolin hub handover <device name>` (or `--id <device id>`) hands a LAN hub over (5.11 "移交中枢"). The administrator submits a `hub.handover` proposal and confirms it first, right there, with this device's confirm key. The page shows the target device and its account, and says that the hub freezes and hands its state over once that account confirms (with `batolin hub accept` on the target) and that the administrator's identity goes to it. A target is named by its id, or by its name among the administrator's own devices. Until the target's account confirms, the hand-over can be withdrawn by the administrator, or turned down by the target's account, with a signed rejection (`batolin confirm --reject`); once the target confirms it can no longer be withdrawn.
