---
"@fluxvita/batolin": patch
---

`batolin confirm` says what each thing that waits for you does and on which computer it was asked for, in place of its id and kind; with only one waiting, it is shown at once. The same words are the first line of the page to confirm, stand before the passphrase, and are in the list of `batolin ui`. After Enter alone at the passphrase, it says that nothing has changed, and how to go on. A new computer is no longer approved there without comparing its check code, as in `batolin device approve`: only in a terminal, so a script with `--passphrase-file` that did this is refused (it can still reject one).
