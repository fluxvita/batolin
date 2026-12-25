---
"@fluxvita/batolin": minor
---

Add the `"For you"` cross-line messages list on `batolin ui` (decision 0055, spec 4.13/4.14, #715): reads `person.inbox` (`waiting: true` + paginated pages) and `person.mark` (`read` / `dismissed`) driven by `board.follow`'s `for_you` counts, orders waiting questions oldest-first ahead of newer messages, folds consecutive messages from the same seat, renders plain text with 0048 link confirmation and explicit unverified disclaimer, reuses the shared seat composer for inline `reply_to` replies (surfacing gone, stopped, and active session-prompt caveats and reverting when an answer fails to arrive) and cross-line `"New message"`, and supports opt-in desktop notifications for new questions without message text.
