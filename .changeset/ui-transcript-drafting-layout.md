---
"@fluxvita/batolin": patch
---

The read-only session transcript in `batolin ui` now groups each turn into a clean drafting-line conversation with collapsible steps and working vertical scroll. Chat view is now the default: `user` prompts ("You") and batolin-delivered messages ("Message via batolin") are visually distinct, `unknown` skip markers remain visible in-place in every view, collapsible activity summaries state both message and tool counts (`N messages · M tool calls` or `Working · ...`) while preserving open state across live updates, substantive mid-turn agent answers before a brief closing reply surface directly instead of disappearing behind a fold, stalled turns show `waiting_for`, cross-day timestamps include the date, final replies include a hover Copy button, and the transcript list scrolls independently under a pinned filter toolbar.
