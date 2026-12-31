---
"@fluxvita/batolin": patch
---

Messages reach a Claude Code session that is between turns at once, even with a command still running in the background; they waited up to two minutes. A session whose person changes it out of a permission mode that skips confirmation gets its messages pushed again from its next turn on, without being closed and opened. While messages wait because of the mode, `batolin status` says so.
