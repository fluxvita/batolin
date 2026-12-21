---
"@fluxvita/batolin": patch
---

`batolin ui`'s board shows a line as soon as it appears on the device or is removed, instead of up to 5 seconds later. When it follows every line, it learns of the change from the run log's line events. It looks at the device's lines every 5 seconds only while those events cannot be followed.
