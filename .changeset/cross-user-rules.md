---
"@fluxvita/batolin-protocol": patch
---

Groundwork: the rules code checks what may reach another user's seats. The checks across users are in the rules code, for the cloud's relay and devices alike: `reachable` (the same user, or an `open` entry), `openedCap` (the cap `open` puts on a message across users, null for the same user's) and `routeAcrossUsers` (a Thread's seats, without the publisher's own or those it cannot reach, fallback subscriptions worked out for each user apart).
