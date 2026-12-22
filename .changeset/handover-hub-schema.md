---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

A LAN hub is handed over only between batolin versions that keep the hub's data at the same version (decision 0040). Each device says its version in its hello, and the hub says its own in the reply. A hand-over is refused before anything freezes:
- when it is proposed;
- on the target before its second confirmation (`batolin hub accept`, or `hub.accept` in the page);
- when the hub takes that confirmation, which is refused with the proposal left pending.

The answer is `schema_mismatch`, naming the device whose batolin to upgrade first, with both sides' versions. It used to freeze the hub for 10 minutes and fail without saying why. Two devices whose batolin keeps the hub's data at different versions must both be upgraded first: from now on, a release (a patch release included) that adds a step to the hub's storage cannot take a hand-over from, or give one to, a release without it.
