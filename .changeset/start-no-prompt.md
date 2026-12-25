---
"@fluxvita/batolin": patch
---

A seat declared in config.json without a `prompt` starts as it should: a Claude Code session no longer gets the word "null" as its first message, and seats of the other hosts begin with batolin's own first words. `batolin seat add` always writes a prompt, so only declarations written by hand were affected.
