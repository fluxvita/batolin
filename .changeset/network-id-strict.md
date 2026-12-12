---
"@fluxvita/batolin": patch
---

Groundwork: a LAN hub's network id is taken in its one spelling only. `cloud.json` and the hub's `hub.json` refuse a `network_id` that is not 22 base64url characters decoding to exactly 16 bytes and back to the same text (a second spelling of the same bytes, the last character's unused bits set, was taken before); the hub does not start on such a `hub.json`, and says which value is wrong. Ids made by `batolin hub start` were always canonical.
