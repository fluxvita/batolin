---
"@fluxvita/batolin": patch
---

Wildcard seats: another device starts a seat on this one by naming it. A seat's `name` in `config.json` may be `{"prefix": "dev"}`. A message to a name under it that no seat has yet (`dev002`) registers that name and starts it as an `on_message` seat with that declaration's command, directory and permission mode, `{seat}` in its prompt made the name: the sender only picks the name. It works on a line of this computer and across devices on a shared line, where the device holds its prefix on the hub and the hub registers the name for it as the message arrives.

- `max_running` (1–32, 2 by default) and `max_names` (1–256, 8 by default) bound each wildcard seat, and a line takes at most 32 of them. A name idle for seven days is unregistered.
- Sessions cannot take a name under a wildcard seat, by registering it or by a rename, and a wildcard seat never takes the line's star hub.
- `batolin status` lists the wildcard seats first, this device's and the prefixes other devices hold; `batolin doctor` reports each, with a warning when its prefix is refused on the hub or its permission mode skips confirmation; `local.status` gives them as `wildcard_seats` and `remote_wildcard_seats`.
- The prefixes reach other devices in a new `holds` field of `sync.pull`, which devices of an earlier version ignore: they answer `unknown_name` for such names, as before.
