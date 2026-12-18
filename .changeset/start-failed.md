---
"@fluxvita/batolin": patch
---

A seat whose start failed says so in its status, instead of looking as if it had not been woken yet. Its `launcher` is `start_failed`, with when (`at`), the adapter's code (`reason`; `launch_timeout` when the launch timed out), whether it is tried again (`retry`) and the adapter's account (`message`, at most 256 characters, for the operator only). A seat with `restart: temporary` is then failed until `batolin seat clear`; an `on_message` seat stays stopped and is tried again when a message can wake it. The next start that succeeds, or `seat clear`, clears it. `batolin status` shows it and `batolin doctor` warns of it.
