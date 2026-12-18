---
"@fluxvita/batolin": patch
---

Each account taken in has an identifier and a display name. The identifier is random, kept in `~/.batolin/accounts.json` across restarts, and new once the account is taken out and in again. The display name is what `batolin account add --label <name>` gave; without one it is made from the directory: `default` for the default account, `<name>` for `~/.claude-accounts/<name>`, the host's name for Antigravity. `batolin account ls` shows each account's display name and quota (unknown for now). `local.status` lists the accounts as `accounts`, and gives `account_ref` and `account_label` in `configured_accounts`. A seat's state object gives `account_ref`, and to an operator `account_label`.
