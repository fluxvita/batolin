---
"@fluxvita/batolin": minor
---

A session can say what a message is: `batolin send` and `batolin reply` take `--mark question` (it needs an answer), `--mark done` (what it was asked is finished) and `--mark progress` (on the way), and so does the `batolin` tool of a dsh session. Whoever gets the message sees it as the line `mark:` above the text. It is the sender's own word: batolin does not check it, and it changes nothing about how the message is delivered. A message from an outside source cannot have one. A computer or a hub with an earlier batolin passes the message on without it.
