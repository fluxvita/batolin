---
"@fluxvita/batolin": patch
---

On a line on the cloud shared with collaborators: `batolin rules show` on a collaborator's device shows the rules as a view (source `view`; only the line's limits and the collaborator's own grant listed as defaulted, nothing outside the view), and shows `grants` and `open` wherever they are written; `batolin rules pull` and `rules push` are refused on a collaborator's device (`not_allowed`: what it gets is a view, nothing to change); `batolin rules explain` explains a name by the rules that judge it (a collaborator's by their grant), and on a collaborator's device only its own user's names; `batolin rules check` no longer compares a collaborator's rules file with the cloud's view. A seat may not subscribe to the state (`$sys.seat.<name>`) of a name this device does not see (`not_allowed`), and is not told the state of one.
