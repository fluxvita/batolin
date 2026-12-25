---
"@fluxvita/batolin": minor
---

Enable writing to your own seats from the seat drawer in `batolin ui` (decision 0042, spec 4.13/4.14): defaults to "When this turn ends" (`deliver: "turn"`), offers "Now" (`deliver: "now"`, `urgent: true`) with an explicit caveat, warns before sending when `rules.show.cannot_answer` lists the seat, surfaces `log.follow` `rejected` outcomes on the affected message, keeps other users' seats disabled, and falls back to an unavailable state when the local process does not support sending from the page.
