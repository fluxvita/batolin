---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

The local protocol has `rules.read` and `rules.write`, for editing a line's rules file from `batolin ui` (operators only). `rules.read` gives the file's text, its SHA-256 and whether it is valid. `rules.write` checks the text first and writes nothing when it has errors; it writes only over the file that was read (its `base_hash`), and answers the new error code `file_changed` when an editor changed it meanwhile; it writes to a temporary file, renames it, and the rules take effect at once. On a line on the cloud it writes the draft.
