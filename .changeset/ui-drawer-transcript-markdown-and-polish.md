---
"@fluxvita/batolin": minor
---

Assistant replies in the seat drawer transcript now render structured Markdown (headings, emphasis, inline and fenced code, lists, quotes, tables, copy-only file paths, and confirmed external links with visible host names) when the local process supports multi-line transcripts, while keeping plain text on older processes, falling back automatically if a large stream drops before syncing, folding long replies with expand controls, and noting when older entries were cut off before reaching the page.
