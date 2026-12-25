---
"@fluxvita/batolin": minor
---

A session that hands work to another seat can be told when it is finished, and need not wait for it inside its own turn: `batolin send <seat> --notify -`, or `notify` in the `batolin` tool of a dsh session. A message from batolin then wakes it when the seat has finished the turn the message went into, when the message did not get there, or when the seat's session ended first; and once before that when the seat is stuck for two minutes, waiting for a person for example. When the seat replies, the reply is all that comes. That a turn is finished does not say that the work is right. It is for seats on the same computer, 20 messages at a time, each for 24 hours at most.
