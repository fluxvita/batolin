---
"@fluxvita/batolin": patch
---

Reconcile `status.get` immediately during line backfill without dropping seats added meanwhile by the live stream, cache `buildThreads` per line across page draws, and keep refreshing delivery outcomes for cross-line and relayed messages sent from `"For you"`.
