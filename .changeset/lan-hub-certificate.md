---
"@fluxvita/batolin": patch
---

Groundwork: the LAN hub makes its own self-signed certificate. A P-256 key and a version 3 certificate written in DER by hand (no dependency), self-signed, named `batolin hub <name>`, valid from a day before it is made (a device's clock may be behind) for 100 years, with basicConstraints CA:FALSE and keyUsage digitalSignature; its fingerprint is the SHA-256 of the DER in base64url. It is in the cloud package, which is not published yet (5.11).
