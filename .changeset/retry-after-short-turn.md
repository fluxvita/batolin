---
"@fluxvita/batolin": patch
---

A message that a session could not take is reliably tried once more after a later one has gone in, and its sender hears how it ended. Before, that could wait for a later turn when the turn that the later message started was very short, or the computer was busy. A message whose turn starts at once now counts as arrived, so `batolin wait --after` ends for it.
