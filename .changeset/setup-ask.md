---
"@fluxvita/batolin": minor
---

Once an agent has set batolin up, one page in the browser asks its person whether they want a helper, and one click sets it up (#1264). A helper is a second Claude Code session that starts when a message comes for it. The agent runs `batolin setup ask`, which opens the page and waits for the answer; it is not given the page's address, and cannot answer. The helper runs batolin's commands without asking, in that one seat only, and stops for its person before any other command or change. Said no to, it is not asked about again. Without a browser, the person runs `batolin setup ask` in their own terminal. For Claude Code only, for now.
