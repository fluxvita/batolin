---
"@fluxvita/batolin": patch
---

`batolin ui` now appends the remote `device_name` to non-local accounts matched from `local.status.remote_accounts[]` (for example `work · laptop`) so same-named accounts across devices stay distinct on both the account rail and Star-Island resource cards, avoids borrowing another account when an `account_ref` does not match, and rounds sub-100% context readings down (so `99.6%` displays as `99%` rather than `100%`).
