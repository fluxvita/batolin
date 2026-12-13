---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

Groundwork: `batolin line share` and `batolin device lines add` return once the line's rules are pulled here, so a rule change can be pushed right after `line share`. `line share` and `device lines` (listing too) are refused in a session from its environment, before the local process is reached; a line name that is not one is a usage error, and a rules file that is a symbolic link or over 256 KiB is refused (`bad_request`) without being read whole. The protocol package exports the rules text limit, `RULES_TEXT_MAX_BYTES` (256 KiB), which the hub and the device now share.
