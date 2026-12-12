---
"@fluxvita/batolin": patch
---

Groundwork: the cloud takes rules that give by name: a line's first rules may list sources, a hub, static subscriptions, allow lists and caps, with `devices` binding the hub (required) and any other name to the owner's devices. `name.register` lets only the bound device register a bound name, a source only when it is listed and bound (an unbound one is left to inbound channels), and a seat never under a source's name. `sync.pull` gives each line's `rules_version`, and `devices` only to the owner's devices that read rules version 2 (others get the rules without it, at version 1 when that is all they read). The page that confirms a new line lists what its rules give by name and the devices they are bound to, with their check codes.
