---
"@fluxvita/batolin": patch
---

Getting started is now: install the package, run `btl start`, rename each session to `<line>:<name>`. `batolin start` starts the local process (or replaces one of another version), lists your Claude accounts and takes in the ones you confirm (each written into `config.json`'s `scan` with its hook installed), sets the current line and writes its default rules file, then runs `batolin doctor`; run again after an upgrade or after adding an account, it comes to the same. Not in a terminal it takes `--yes`, `--account` and `--line`. `batolin uninstall` is the other side: it takes the hooks out, stops the local process and the instances batolin started, and leaves batolin disabled until the next `batolin start`; the data directory is kept unless `--purge` (a device joined to a cloud is revoked first). The README and `docs/getting-started.md` follow this flow.
