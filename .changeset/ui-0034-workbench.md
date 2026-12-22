---
"@fluxvita/batolin": patch
---

`batolin ui` adds a multi-line workbench aligned to the 0034 UI page API for observing seats, threads, transcripts, rules, accounts, doctor diagnostics, and LAN decision inbox proposals and joins.

The browser page determines capabilities strictly from `ui.info`, opens proposals via `proposal.show` before confirming or rejecting with the returned `content_sha256` and passphrase proof (including `hub.addresses` and `hub.accept` for hub handovers), claims pending joins via `join.claim` into `proposal.show`, enters seats via `seat.enter` without constructing shell commands, and shows message sending as unavailable until person-sender support ships. Styles are extracted into `src/ui/page/app.css`, page views are split into modular ES files under `src/ui/page/`, and `packages/local/demo/ui-demo.ts` implements the same 0034 contracts with synthetic data.
