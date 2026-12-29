---
"@fluxvita/batolin": minor
---

`batolin line leave` on a LAN hub no longer asks for your passphrase: it asks once, says that all your computers leave the line, that messages not delivered yet are dropped and your sessions stay, and that only its owner can let you back in, and leaves at once. In a script it takes `--yes`, also where a passphrase file was given before. A session cannot do it for you, and the owner of a line cannot leave it. With a hub of an earlier version it is confirmed with your passphrase as before.
