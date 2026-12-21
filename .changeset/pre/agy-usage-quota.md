---
"@fluxvita/batolin": patch
---

The Antigravity adapter reads the account's quota with `agy usage` and reports it to batolin, for the seats' signals. It reads after each batch, and every 10 minutes while a batch or a claimed conversation's turn runs; it never reads more than once a minute, and never while Antigravity is not in use. Output not shaped as expected is reported as unknown, never guessed.
