---
"@fluxvita/batolin": minor
---

An upgrade that changes the form of the hub's data keeps a copy of it first, for 14 days, and `batolin start` says so. `batolin local go-back` goes back to it for the version before: it says what will be gone, keeps closed what you closed since (computers revoked, people taken off a line, seats no longer open, passphrases that were reset), and names the commands to run next; `--undo` takes it back. Without room for the copy the hub is not upgraded; `batolin start --no-copy` does without it. Removing a line or an account deletes the copy with it. A computer without a hub needs none of this: install the version before again, and it goes on with the same data.
