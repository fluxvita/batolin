---
"@fluxvita/batolin": patch
---

`batolin wait` no longer returns at once with a state the seat has already left. `seat.wait` (and `batolin wait`) without `after` no longer returns at once with a state the seat had just before the one it is in, when the two changes fell within the same millisecond: it waits from the state the seat is in now.
