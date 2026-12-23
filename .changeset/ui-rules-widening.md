---
"@fluxvita/batolin": patch
---

`batolin ui`'s page can ask what a rules text not saved yet would widen: `rules.check` with `line`, `text` and `base_hash` answers with the changes that may give more than before, compared as the confirmation page does with the rules the page read, or with those in effect when the file is broken or gone. A `rules.write` from the page that widens the rules at once must carry the `widens_sha256` of the lines the page was given; without it, or for another text, the answer is `widens_unseen` and nothing is written. These two requests may be up to 1 MiB, so that any rules file can be saved from the page; the others stay at 64 KiB. `proposal.show` gives `target_here` for a hand-over of the hub: whether this device is its target.
