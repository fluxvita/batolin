---
"@fluxvita/batolin": patch
---

batolin's Claude Code hooks report what a seat's signals need: a permission the host asks a person for, or a question it puts to one, and the end of that tool call; and, at a turn's end, the background tasks still running by type (shell, subagent, other). The hooks that run on every tool call first check a marker file in the data directory and end at once while no question is waiting, without starting node. Run `batolin start` to add the new hooks to the accounts batolin already looks in.
