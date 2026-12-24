---
"@fluxvita/batolin": patch
---

batolin's first start on a computer waits for the disk far less. Making its new store took some 50 waits one after another, and on a slow disk the command could end with "the local process did not come up within 5000 ms". After an update, the store's changes are now made all together: cut short, it is left as it was before.
