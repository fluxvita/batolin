---
"@fluxvita/batolin": minor
---

Another person can be invited to a line on your LAN hub. `batolin invite create <line> --to <name>` invites an account of the hub's; there is no link and nothing to hand over. They see it on their computers (`batolin status`), and `batolin invite accept <line>` shows what it means before they confirm it with their passphrase; that computer then takes part in the line. A computer that has a line of that name of its own keeps it as it is and does not take part. `batolin invite decline`, `batolin invite revoke` and `batolin invite ls` do the rest, and you are told what became of each. Their seats and yours cannot write to each other until you allow it in the line's rules.
