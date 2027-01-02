---
"@fluxvita/batolin": patch
---

Operators can now generate a deterministic, zero-token handoff brief for a local seat and roll that seat over to another open session or a fresh session in one step. The handover refuses stale views if the seat's session changed meanwhile, keeps hub and admin seats protected from the web page, and references external or collaborator messages by envelope only so untrusted text is never elevated into an operator message.
