---
"@fluxvita/batolin": patch
---

A session named `<line>:<seat>` is claimed on a line on the cloud too: a name this device does not hold yet is registered with the control plane first, then claimed (4.2, 5.0). Offline, nothing is registered or claimed until connected; a name the control plane refuses (taken by another device, or not allowed by the rules) is not claimed. A session renamed to another seat's name follows the same way: the new name is registered first, and only then does the session leave its old seat; offline or refused, it stays as it was and its state shows `name_mismatch`. A refused name is asked again after 30 seconds, or at once when the line's names or rules change.
