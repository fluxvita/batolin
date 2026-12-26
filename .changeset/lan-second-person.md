---
"@fluxvita/batolin": minor
---

Another person can be on your LAN hub. `batolin hub user add <name>` makes their account and shows a pairing code once; on their computer `batolin device join --lan <address> --pair <code>` brings it in, the hub known by the code before anything is sent. You are told when the code is used, on which computer, and its check code to ask them about; a code used already is refused and says so. `batolin hub user ls` lists the accounts. They cannot be invited into a line yet.
