---
"@fluxvita/batolin": patch
---

`batolin ui` adds a multi-line workbench aligned to the 0034 UI page API for observing seats, threads, transcripts, rules, accounts, doctor diagnostics, and LAN decision inbox proposals and joins.

The browser page determines capabilities strictly from `ui.info`, renders plain text without HTML or markdown link rewriting, checks decision response `state` before marking proposals confirmed/rejected, handles `board.follow` termination, filters expired proposals locally using server timestamp units, opens proposals via `proposal.show` before confirming or rejecting with `content_sha256` and passphrase proof, claims pending joins via `join.claim` into `proposal.show`, enters seats via `seat.enter` without constructing shell commands, and shows message sending as unavailable until person-sender support ships.

Depends on #439 and #441: live rule writes with widening checks (`rules.check` returning `widens`/`lines`/`takes_effect`/`widens_sha256` and `rules.write` enforcing `widens_sha256`) and hub handover confirmation (`proposal.show` returning `target_here` to choose `hub.accept` vs `proposal.confirm`) fail closed when connected to an older backend that does not return those fields.

The UI defaults to English, removes unsourced canvas fields and non-spec terminology, extracts styles into `src/ui/page/app.css`, splits the board renderer into modular ES files under `src/ui/page/`, and updates `packages/local/demo/ui-demo.ts` with synthetic data matching these contracts.
