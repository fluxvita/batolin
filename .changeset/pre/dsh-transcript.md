---
"@fluxvita/batolin": patch
---

`batolin seat show --transcript` and `batolin ui` show a dsh seat's conversation. batolin follows the session's record, which dsh writes as zstd frames, read only. It shows what was said by the person, by batolin and by the model, and the tool calls with their results. A part too large to show (a frame that decodes to more than 16 MiB, or a line longer than 4 MiB) is skipped and marked in its place, never held in memory whole.
