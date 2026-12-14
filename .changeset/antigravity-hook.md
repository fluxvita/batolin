---
"@fluxvita/batolin": patch
---

Messages reach Antigravity conversations. `batolin account add --host antigravity` turns Antigravity on and puts batolin's plugin into `~/.gemini/config/plugins/batolin/`, which the Antigravity app and its CLI (`agy`) both load: a conversation then gets a line pointing at `batolin guide` when it starts, and the messages waiting for its seat at the start of each turn, as a user message framed as from other agents. `batolin account rm --host antigravity` (and `batolin uninstall`) takes the plugin out and turns Antigravity off, which ends its seats' instances; `account ls --host antigravity` and `batolin doctor` show where it stands. `batolin uninstall --json` now prints one JSON document.
