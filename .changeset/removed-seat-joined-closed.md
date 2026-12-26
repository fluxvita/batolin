---
"@fluxvita/batolin": patch
---

A seat removed with `batolin seat unregister` also stays removed when its session had joined it with `batolin join` and was closed at that moment, or had waited for it, or had lost it to another session: opened again, the session says that it is no seat, and why. A session that has become another seat since keeps that one.
