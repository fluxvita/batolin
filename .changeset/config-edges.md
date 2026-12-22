---
"@fluxvita/batolin": patch
---

An `adapters.dsh` entry in `config.json` that takes no dsh account in (only `claim`, say) no longer starts the dsh adapter: it starts once `env` or `scan` has an entry, as `batolin account add --host dsh` writes them. An Antigravity entry that is not enabled is no longer listed in `local.status`'s `configured_accounts` and `accounts`, so `batolin hub start` no longer asks for `--same-user` on its account.
