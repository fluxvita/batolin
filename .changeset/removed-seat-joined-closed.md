---
"@fluxvita/batolin": patch
---

A seat removed with `batolin seat unregister` also stays removed when its session had joined it with `batolin join` and was closed at that moment, or had waited for it, or had lost it to another session: opened again, the session says that it is no seat, and why. A session that has become another seat since keeps that one. `batolin seat unregister` tells of the seat's session also when it is closed: that it is no seat any more, and how to have it back.
