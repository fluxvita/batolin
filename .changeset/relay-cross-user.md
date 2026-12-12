---
"@fluxvita/batolin": patch
---

Groundwork: the cloud delivers messages across users where a line's rules open the way. The cloud's relay delivers across users where the line's rules open it: a message reaches another user's seat, by `seat.<x>` or a Thread, only through an `open` entry from its sender to that seat, checked again before it is pushed. Fallback subscriptions are worked out for each user apart, after the publisher's own seat and the seats it cannot reach are taken out. A collaborator's names publish, subscribe and are limited by their `grants` entry. A seat's status (`status.get`, `status.follow`) and `$sys.seat.<x>` subscriptions are for those who see the seat: the owner every one, a collaborator their own and those opened to them; a follow ends as if the seat were gone when it is no longer seen.
