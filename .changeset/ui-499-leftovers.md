---
"@fluxvita/batolin": patch
---

In `batolin ui`, Threads can be read in a narrow window, the overview of all lines no longer shows a line's cards through, unsaved rules stay when you switch lines, and an open menu keeps the keyboard's place.

- Threads view keeps a readable message timeline without composer overlap at 900×700 and fits cleanly with no horizontal overflow at 420×800.
- All-lines overview hides the single-line board viewport and controls so seat cards and `YOU` no longer sit behind the line graphs.
- Unsaved rules edits are retained per line across line switches until saved (`rules.write` ok) or explicitly cancelled, restoring pending widening warnings and check/write errors on switch-back; saves that resolve or fail while their editor is no longer visible always report the result in the receipt with the original line name.
- Refreshing an open line menu reconciles options in place by value so the keyboard-focused option keeps focus across async `line.list` updates.
