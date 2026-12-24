---
"@fluxvita/batolin": patch
---

A seat taken out of `config.json` is wound down in order: messages to it are refused at once, what runs finishes its turn and may still answer, and once it has stopped the name is given up and the senders of what was not delivered are told. A session a person opened goes on, no longer as the seat. A seat that was also registered, or that a session joined by itself, only loses its declaration. Before, the name stayed, on a line that is not shared, and messages waited there for nobody.
