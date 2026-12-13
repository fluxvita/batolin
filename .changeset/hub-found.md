---
"@fluxvita/batolin": patch
---

Groundwork: a device finds its LAN hub again when the hub's address changed (5.11 "地址变了").
- **When it looks.** After 3 failed connections in a row, the device looks for hubs of its network by mDNS, at most once a backoff interval (30 s, doubling to 5 minutes).
- **How each one is tried.** On a connection that only observes its certificate:
  - The pinned certificate: only `cloud.json`'s address changes.
  - Another certificate: the hub's own `hub.moved`, from the new `GET /lan/moved`, must be signed by the pinned hub, be for this network, have a later epoch, not be expired, and hand over to the very certificate presented. Only then is it pinned, and its epoch taken.
- **Nothing else on that connection.** No token and no proof is sent there before one of these holds.
