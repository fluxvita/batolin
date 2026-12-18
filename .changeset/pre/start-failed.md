---
"@fluxvita/batolin": patch
---

A seat that could not be started says so in its status, instead of looking as if it had not been woken yet. Its `launcher` is `start_failed`, with:

- `at`: when it failed;
- `reason`: a code shared by Claude Code and Antigravity: `bad_start`, `not_started` (the host's program did not run, or ended before it gave a session; `start.cwd` missing, for one), `no_session`, `still_running`, `resume_copy`, `bad_resume` or `settings_unwritable`; `launch_timeout` when the launch timed out;
- `retry`: whether it is tried again;
- `message`: the host's account, at most 256 characters, shown to the operator only.

A seat with `restart: temporary` is then failed until `batolin seat clear`. An `on_message` seat stays stopped, and is tried again when a message can wake it. The next start that succeeds, or `seat clear`, clears it. `batolin status` shows it, and `batolin doctor` warns of it. A host that wants the person to trust the working directory first is still `host_untrusted`.
