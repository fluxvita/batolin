---
"@fluxvita/batolin": patch
---

An adapter can declare a host whose sessions are conversations run one batch per process (`instances: per_batch` in its `hello`), and one with a single login (`accounts: single`). A per_batch host's sessions may be listed, claimed and started with no pid (`pid: null`); its instance is the conversation, known by its session id, so a batch's process ending or the next batch running under another pid does not end it. Hosts that declare neither, Claude Code among them, behave as before.
