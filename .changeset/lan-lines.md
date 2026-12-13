---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

Lines are shared from the command line, and sessions on a shared line reach each other across computers.

- `batolin line share <line>` puts a line of this computer's own on the LAN hub or cloud it joined, its rules file as the first rules (checked first: valid, at most 256 KiB, a `star` hub bound in `devices`), and this device takes part in it. It returns once the rules are here, so a change can be pushed right after.
- `batolin device lines` lists the shared lines this device takes part in, and `device lines add <line>` and `remove <line>` change them. A change made after another one was proposed fails (`lines_changed`) rather than undoing it; run it again then.
- A session named `<line>:<seat>` on a shared line is registered with the hub first, then claimed: offline, or refused (the name taken by another device, or not allowed by the rules), it is not claimed. It is asked again after 30 seconds, or at once when the line's names or rules change.
