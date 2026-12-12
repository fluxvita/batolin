---
"@fluxvita/batolin": patch
---

`batolin doctor` sorts what it finds into errors, warnings and notes. `batolin doctor` gives every finding a level: `error` (something does not work), `warning` (act on it, or it will go wrong) or `info` (good to know). Only errors change the exit code, as before. Info: `turn` not yet probed on the host's version (messages are delivered when the session is idle, or it takes them itself; `batolin doctor --probe` enables it), the proxy and certificate variables a host's resident process carries (background sessions go on using them), and which account a resident process serves when it is not the default one. A rules file's problem names the file in `batolin start` too. `batolin start` lists errors and warnings and only counts the notes.

`doctor --json` lists every finding in one `checks` array, each `{level, code, message, …}`. The `warnings`, `cloud` and `builtin_adapters` arrays are gone: their entries are in `checks`, with the old `kind` as `code` (the cloud's as `cloud_unusable`, `cloud_revoked`, `cloud_reregister_required`, `cloud_replaced`, `cloud_not_admitted`, `clock_skew`; the built-in adapters' as `builtin_adapter`) and `severity` as `level`. `rules` (rules.check as it is) and `local` stay; rules.check's problems are in `checks` too, as code `rules`.
