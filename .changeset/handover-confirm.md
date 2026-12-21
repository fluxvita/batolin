---
"@fluxvita/batolin": patch
---

`batolin confirm`, and `batolin ui`'s `proposal.confirm`, no longer confirm a hand-over of the hub to this device: that confirmation is given only by taking the hub over (`batolin hub accept`, or `hub.accept` in the page). Confirmed any other way, the old hub froze while no new one started here, and the hand-over failed 10 minutes later. Rejecting it works as before. In the page, `hub.accept` also goes on with a hand-over under way only when it is this proposal's.
