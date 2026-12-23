---
"@fluxvita/batolin": patch
---

`batolin start` helps with several computers. At its end, in your own terminal and once, it asks whether you use several computers together. On the first one it starts a hub, shares a line and waits to approve the others; on another it finds the hub, joins it, and lets you choose the lines to take part in. It runs the existing commands in order, with every question, passphrase and check code of theirs. `batolin start --several` comes back to it any time and goes on wherever it was left.

A LAN hub answers a new read-only request, `line.available`: the lines your account owns or works on, so that a computer that has just joined can list them. With an older hub, you type the line's name.
