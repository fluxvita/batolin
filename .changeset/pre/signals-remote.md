---
"@fluxvita/batolin": patch
---

A seat's signals and its account reach this user's other devices. `status.report` carries a seat's `signals`, the argv of the command to attach to it (`attach_argv`) and its account's identifier (`account_ref`); the hub gives them whole to the user's own devices, and to a collaborator's only the numbers and levels, with a question as `{kind, since}`. A question's change is reported at once, other signals at most every 15 seconds. On another device, a remote seat's state object carries them, checked again. Each device reports its accounts' quotas (`account.report`), and `local.status`'s new `remote_accounts` lists those of the user's other devices (`account.list`), with the device each is on. A hub of an earlier version keeps none of this, and the rest works as before.
