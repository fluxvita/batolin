---
"@fluxvita/batolin": patch
---

batolin can start and run seats in dsh, DeepSeek's agent. Each batch of messages runs in a dsh process of its own: batolin starts the seat's `start.argv` (a dsh profile set up for batolin), resumes the seat's session, sends the batch and waits for the turn to end. The seat declares its provider and model in `start.options`. Approvals are off by default: dsh turns a tool call that needs one down at once, and the turn goes on. With `start.options.approvals` set to `ask`, a waiting approval blocks the seat until it is turned down after `approval_timeout_seconds` (600 unless set); batolin never approves one. The dsh adapter starts only once `config.json` has `adapters.dsh`.
