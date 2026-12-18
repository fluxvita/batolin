---
"@fluxvita/batolin": patch
---

When batolin cannot start a seat on Claude Code or Antigravity, the seat's status now says why in a word shared by both hosts: `bad_start`, `not_started`, `no_session`, `still_running`, `resume_copy`, `bad_resume`, `settings_unwritable` or `host_untrusted`. For example, `not_started` means the host's program did not run or ended before it gave a session, including when `start.cwd` does not exist.
