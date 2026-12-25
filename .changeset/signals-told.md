---
"@fluxvita/batolin": patch
---

The boards of `batolin ui` and `batolin status --follow --json` are told when a seat's context use or its background tasks change while its state does not. They showed the old figures until the state changed. It is told when the context use moves by 5 points (by 1 from 80 % on), at most once in 10 seconds for each seat, and other computers are told the same. A question is told at once. The text of `status --follow` and `seat show --follow` is not printed again when it would read the same.
