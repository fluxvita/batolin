---
"@fluxvita/batolin": patch
---

Fixes the four UI issues left over from #427 (#499):

- Threads view keeps a readable message timeline without composer overlap at 900×700 and fits cleanly with no horizontal overflow at 420×800.
- All-lines overview hides the single-line board viewport and controls so seat cards and `YOU` no longer sit behind the line graphs.
- Switching lines right after pressing Save no longer asks to discard the edit while `rules.check` or `rules.write` is already in flight for the unchanged text; failures and widening prompts still report the original line name.
- Refreshing an open line menu reconciles options in place by value so the keyboard-focused option keeps focus across async `line.list` updates.
