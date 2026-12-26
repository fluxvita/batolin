---
"@fluxvita/batolin": patch
---

With Homebrew's Node.js, batolin's hooks keep working after Node.js is upgraded, and `batolin start` and `batolin doctor` no longer warn about Homebrew's directories. Before, the hooks went on running the Node.js of before the upgrade, and stopped working once it was removed; `batolin start` did not repair them. If you installed batolin with Homebrew's Node.js, run `batolin start` once after you upgrade.

The check of who may change what the hooks run lets macOS's `admin` group pass, whose members can change any file with sudo. A hook entry whose Node.js is gone is now written anew on every system.
