---
"@fluxvita/batolin": patch
---

A seat whose session joined without its host adapter tracking it (such as an ordinary-titled conversation in Antigravity's app) now says calmly in `batolin ui` and `batolin seat show --follow --transcript` that its conversation cannot be read there, instead of retrying over and over, and stays untracked when its adapter reconnects.
