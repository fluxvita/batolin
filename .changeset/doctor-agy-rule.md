---
"@fluxvita/batolin": patch
---

`batolin doctor` warns when Antigravity's settings allow all of batolin's commands (`command(batolin)` or `unsandboxed(batolin)`, and the same with `btl`), and says how to take the rule out. The release notes of 0.2.3 suggested it at first, but such a rule also lets a session write what batolin prints, messages from others in it, into any file without asking you. batolin does not change the settings.
