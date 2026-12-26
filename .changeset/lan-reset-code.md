---
"@fluxvita/batolin": minor
---

A person on your LAN hub who forgot their passphrase on every computer can be helped. `batolin hub user reset <name>`, confirmed with your passphrase, shows a reset code once; on one of their computers `batolin device confirm-key reset --code -` asks for it and for a new passphrase. The code lasts an hour and works once, on a computer of theirs only. Their computers are told that you did it, and you are told when the code is used, on which computer, or when five wrong ones made it void.
