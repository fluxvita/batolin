---
"@fluxvita/batolin": minor
---

Antigravity and Codex seats now report measured context usage from their local session records on scan and after turns, including immediate backfill for idle seats after a restart. Codex reports exact percentage, window size, and token count when its rollout records `model_context_window`; Antigravity reports measured prompt tokens (`used_tokens`) under `state: "unknown"` (`reason: "no_window_size"`) without guessing a percentage.
