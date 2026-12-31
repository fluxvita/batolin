---
"@fluxvita/batolin": patch
---

On a computer whose hub was handed over to another one, `batolin local go-back` changes nothing and says where the hub is and that installing the version before is enough; `batolin start` and `doctor` no longer send anybody to it there. No copy is kept of a hub that was handed over, and the one from before the upgrade is deleted once it is (#1226).

With an older batolin installed again while a newer one's hub still runs, `batolin start` says that this version can run the hub, and how, where it can; it said that the hub's data is newer than it knows (#1145).
