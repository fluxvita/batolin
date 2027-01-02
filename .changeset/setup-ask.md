---
"@fluxvita/batolin": minor
---

Once an agent has set batolin up, one page in the browser asks its person whether they want a helper, and one click sets it up (#1264). A helper is a second Claude Code session that starts when a message comes for it. The agent runs `batolin setup ask`, which opens the page and waits for the answer; it is not given the page's address, and cannot answer. The helper runs batolin's commands without asking, in that one seat only, and stops for its person before any other command or change. Said no to, it is not asked about again. Without a browser, the person runs `batolin setup ask` in their own terminal. On the same page, and not ticked at first, the person can let sessions of that account run batolin's commands without asking, which takes a fingerprint or the computer's password (a passkey of this computer) besides the click; `batolin setup passkey rm` forgets it, and `batolin doctor` says when it was registered. For Claude Code only, for now.
