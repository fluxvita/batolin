---
"@fluxvita/batolin": patch
---

A message pushed to a Claude Code session in a turn no longer counts as having entered it when only others went in at that moment. Claude Code tells batolin's hook of a turn's start also when messages go into a turn that is running, and batolin took all it had handed over as in, so `batolin wait --after` could end too soon. Now it goes by which messages the host put in. One that never went in is said to be unconfirmed after two more turns, instead of never. Sessions that are open need nothing done: the hook is the one of the batolin installed.
