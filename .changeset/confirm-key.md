---
"@fluxvita/batolin": patch
---

Groundwork: a device's confirm key for a LAN hub. The command line makes a P-256 key pair and keeps its private key in `<data directory>/confirm-key.json`, encrypted under a passphrase the person sets (scrypt N=2^17, r=8, p=1, then AES-256-GCM, the file's public key and scrypt parameters authenticated with it); the local process never reads it. A passphrase is at least 12 characters, NFC-normalised; it is typed in a terminal without echo (a new one twice), or read from a file only its owner may read (`--passphrase-file`), never from an argument, an environment variable or standard input. `batolin device passphrase` changes it, keeping the key.
