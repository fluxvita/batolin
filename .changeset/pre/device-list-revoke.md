---
"@fluxvita/batolin": patch
---

A lost or stolen device is revoked from another of yours: `batolin device list` finds it, `batolin device revoke <name>` revokes it.

`batolin device list` lists the devices of this device's account: name, check code, which one is this device, when each last connected, and which are revoked. `batolin device revoke <name>` (or `--id <device id>`) revokes one of them, confirmed on the spot on a LAN hub; this device itself is `batolin device reset-key`'s. `device.revoke` takes `device` or `device_name` (a name among this account's devices), and its confirmation pages say what a revocation does. On a LAN hub, the administrator's last device not revoked cannot be revoked (`device reset-key` included). The local protocol has `cloud.devices`, the control channel `device.list` (both deployments).

The confirmation page of a device asking to join (`batolin device approve`, `batolin confirm`) says a new device that calls itself by its name asks to join the account, to compare the check code, rather than showing it as the device the proposal came from.
