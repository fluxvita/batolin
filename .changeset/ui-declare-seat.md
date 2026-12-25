---
"@fluxvita/batolin": minor
---

Add declaring and removing seats from `batolin ui` (decision 0051, spec 4.13/4.14): "New seat" loads `seat.choices`, validates with `seat.add` (`check: true`), shows field-scoped errors and out-of-scope terminal commands, previews the exact declaration before confirming with `sha256` (re-previewing on `file_changed`), and supports two-step `seat.remove` confirmation with quoted external names on their own indented lines.
