---
"@fluxvita/batolin": patch
---

`batolin start --account <dir>` keeps an Antigravity that is enabled already, and updates its plugin, as `start` without `--account` does. It used to leave it out of the run altogether, so the plugin stayed at an older version after an upgrade.
