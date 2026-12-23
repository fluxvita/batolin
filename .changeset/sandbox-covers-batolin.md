---
"@fluxvita/batolin": patch
---

`batolin doctor` and `batolin seat add` warn about a dsh seat that works in a directory holding batolin's own files, your home directory for example: its sandbox does not keep it from changing batolin. From 0.3.0 on such a seat will not start; give it the project's own directory as `start.cwd`.
