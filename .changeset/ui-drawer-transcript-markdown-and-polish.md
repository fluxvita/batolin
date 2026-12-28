---
"@fluxvita/batolin": minor
---

Seat details transcripts now render Markdown replies, surface structured agent questions outside step folds, add a right-edge turn jump rail, fix header tab wrapping and composer footer alignment, and support trackpad pinch-to-collapse on drawers.

- Replies in the Seat details transcript render headings, emphasis, lists, blockquotes, tables, fenced code blocks with copy buttons, copy-only file and session chips, and confirmation-guarded external links, with long replies folded until expanded.
- Multi-step turns keep intermediate notes inside collapsible step folds when a full final reply is present, while structured agent question prompts stay visible and fill the message box on click without sending until you press Send.
- Narrow and wide Seat details headers keep the Overview / Transcript tabs on one line with the close button pinned at the top right, and place composer status hints on their own row so Send stays aligned.
- Pinching in on a trackpad closes Seat details (and steps the Board threads drawer from expanded to docked to closed) without leaking zoom onto the canvas behind it.
