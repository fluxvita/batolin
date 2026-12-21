---
"@fluxvita/batolin": patch
---

dsh seats now run end to end: batolin passes a seat's `start.options` (provider, model, approvals) to its adapter, and shows the question and context the dsh adapter reports. A seat that uses an option the host's adapter does not take is not started: the host's seats are marked failed, with the option named. A dsh session is taken only from a dsh home taken in as an account: batolin neither reads nor writes a dsh home you did not add.
