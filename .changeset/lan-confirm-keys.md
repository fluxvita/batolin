---
"@fluxvita/batolin": patch
---

Groundwork: the LAN hub records each device's confirm key. A new step of the LAN hub's own migration chain adds `confirm_keys`: one P-256 public key in force per device (checked as `{kty, crv, x, y}` with canonical coordinates, its RFC 7638 thumbprint computed by the hub), changed only by a reset, which revokes the old key and registers the new one together; revoked keys stay as rows, and a key is never registered twice.
