---
"@fluxvita/batolin": patch
---

The run log records when a line appears, is removed or becomes the current line. The run log records `line` events: a line appearing on this device (`action: "appeared"`: a declared or registered seat, a registered source, or a directory under `lines/`), removed (`"removed"`), or becoming the current line (`"current"`, from `batolin line use` or `batolin start`). For an operator, `batolin log` and `log.query`/`log.follow` filtering by a line show every line's `line` events; a seat sees its own line's only.
