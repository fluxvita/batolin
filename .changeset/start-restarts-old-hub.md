---
"@fluxvita/batolin": patch
---

After an update of batolin, `batolin start` restarts this computer's hub too when it still runs an older version: before, only the local process was replaced, and the hub went on with the old program without a word. Its address, certificate and network stay the same, and the other computers connect again by themselves within seconds. A hub that is meant to run and does not is started. A hub being handed over, or one newer than this batolin, is left as it is. `batolin hub status` shows the version the hub runs, and `batolin doctor` warns when it is not this one's.
