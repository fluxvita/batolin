---
"@fluxvita/batolin": patch
---

`batolin start` no longer hangs at a question that comes after the list of accounts, such as whether to put batolin's plugin into a dsh profile: the answer was never read. If it hung for you, run `batolin start` again; what it had done before stays.
