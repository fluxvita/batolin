---
"@fluxvita/batolin": patch
---

A message on its way to the hub when this device leaves its line is no longer dropped: the hub's answer decides, so one the hub took counts as sent. Messages that do go unsent because their line was left now say so. The sender's notice reads "this device no longer takes part in line <line>" instead of "this device left the hub", and the run log's `not_sent` reason is `left_line` instead of `left_cloud`.
