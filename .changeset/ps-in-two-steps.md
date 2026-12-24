---
"@fluxvita/batolin": patch
---

Processes with very long command lines no longer make your own commands count as an agent session's. batolin read every process's command line to tell who runs a command, and gave up on all of them when the output was too long. It now reads those of the few processes above the command only. When they cannot be read, the refusal and the run log say why, and `batolin doctor` tells of it for an hour.
