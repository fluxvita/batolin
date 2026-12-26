---
"@fluxvita/batolin": minor
---

When you invite somebody to a line on your LAN hub you can choose which of your seats and theirs may write to each other: at a terminal `batolin invite create` asks, or give `--open <seat>` (a prefix with `*`, too) and `--wake` for messages that wake a session. They see it before they accept. Nothing is opened for a computer you have not seen on the page: it lists each one of theirs you have not checked yet with its check code, to ask them about in person or by phone. If they had none yet, you are told when they have accepted, and `batolin invite open <line> --to <name>` opens it then. `batolin rules push` lists such computers too.
