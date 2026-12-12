---
"@fluxvita/batolin": patch
---

Groundwork: a device follows its LAN hub's `hub.moved` (5.11 "移交中枢"). Its signature is checked with the pinned certificate's key over the bytes as they came, then the content read: in its JCS form only, this network, a later epoch, not expired, dated at most 10 minutes ahead and holding at most 30 days, an IP address other devices reach (not unspecified, loopback, multicast, broadcast or link-local; the old hub's `hub.transfer` refuses the same), a certificate a hub makes and its fingerprint. One `hub.moved` is followed per connection, and never to an epoch earlier than `cloud.json`'s. Followed, `cloud.json` gets the new address, certificate, fingerprint and epoch, and the device connects there with the new certificate pinned; anything else is logged and not followed. Messages refused with `hub_moving` while the hub hands over stay on the device and are sent again on the new hub.
