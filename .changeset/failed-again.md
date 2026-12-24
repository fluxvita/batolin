---
"@fluxvita/batolin": patch
---

A message given up because the recipient's session could not take it is tried once more, with a `late:` line, when that session takes messages again or another one takes its seat. Its sender is told that it stopped and, later, whether it arrived. `batolin status` shows how many messages stopped, and `batolin doctor` warns about them.
