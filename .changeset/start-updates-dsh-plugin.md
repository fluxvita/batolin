---
"@fluxvita/batolin": patch
---

`batolin start` brings batolin's dsh plugin up to date in the profiles you put it into before. After an upgrade it used to stay the old one until you ran `batolin account add --host dsh --profile <name>` again. Restart dsh to load it.
