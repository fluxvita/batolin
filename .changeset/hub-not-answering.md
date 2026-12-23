---
"@fluxvita/batolin": patch
---

A hub that is busy or stuck is no longer said to be stopped. `batolin hub status` and `batolin doctor` say that its process is there and does not answer, and `batolin start` leaves it as it is. `batolin hub stop` stops it as well, after checking that the process really is this computer's hub; if it does not react, it asks whether to end it by force (`--force` outside a terminal). When the hub's storage is locked, `hub status` says that it does not know whether the hub is being handed over, instead of saying that it is not.
