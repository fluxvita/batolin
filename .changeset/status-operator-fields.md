---
"@fluxvita/batolin": patch
---

`batolin status --json` and `batolin ui` show each seat's session name and account. For an operator, `status.get` and `status.follow` give a seat's state object two more fields: `session_name`, the name its host lists for the live instance's session, and `account`, the instance's account (its configuration directory, as `local.status`'s `config_dir`); `null` when not known, and for a seat on another device. A seat or a source does not get them, and the state objects reported to the cloud do not carry them.
