---
"@fluxvita/batolin": patch
---

Groundwork: a change to a device's lines no longer takes the device out of a line it joined after the change was proposed. A `device.lines` proposal carries `base`, the lines it was made against, from a web page and from a device alike; confirmed after the device's lines changed, it fails with `lines_changed` and nothing changes (decision 0029). `batolin device lines add` and `remove` send `cloud.lines` as the base and say to run them again on `lines_changed`. The confirmation pages say what the device will join and leave, and that its names are unregistered on a line it leaves.
