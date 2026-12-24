---
"@fluxvita/batolin": patch
---

`batolin doctor` and `batolin seat add` also warn of a dsh seat that may write and works inside the directory of batolin's own modules, for example in `packages/local/src` of the checkout batolin runs from: what it changes there, batolin runs next. From 0.3.0 on batolin will not start such a seat.
