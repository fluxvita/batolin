---
"@fluxvita/batolin": patch
---

A dsh that is open while batolin starts is taken in again by itself. It could be refused for good in the first moments, before batolin knew your dsh accounts, and its sessions were then unseen until that dsh was started again. The same goes for a dsh opened before its account was taken in: it connects within a minute of `batolin account add`.
