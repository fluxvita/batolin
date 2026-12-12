---
"@fluxvita/batolin": patch
---

Groundwork: `batolin device approve <user code>` approves a new device of the person's own on a LAN hub, from another of their devices. It claims the code (typed in any case, with or without the hyphen), shows the approval's own content (the device's name, its key, the check code) and asks whether the device is at hand and shows that code: yes confirms it with the confirm key, no rejects it, so nothing is left pending. `--list` shows the joins waiting (never their user codes) and `--reject <index>` clears one.
