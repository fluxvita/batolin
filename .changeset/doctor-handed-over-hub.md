---
"@fluxvita/batolin": patch
---

`batolin doctor` no longer treats a handed-over LAN hub as an active hub with errors or warnings when its old LAN address disappears or when it shares the user account. Instead, it reports a single informational note explaining what remains and how to clean it up with `batolin hub remove`, stating directly when every computer has already followed. A handed-over hub also stops holding off system idle sleep.
