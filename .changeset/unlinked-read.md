---
"@fluxvita/batolin": patch
---

On Linux, a command that read one of batolin's files just as it was removed or replaced, such as `batolin hub status` while the hub stopped, could end with "has 0 hard links; expected 1". It no longer does.
