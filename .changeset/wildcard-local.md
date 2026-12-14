---
"@fluxvita/batolin": patch
---

Wildcard seats on lines not on the cloud: a seat's `name` in `config.json` may be `{"prefix": "dev"}`. A message to a name under it that is registered nowhere (`dev002`) registers that name and starts it as an `on_message` seat with that declaration's command, directory and permission mode, `{seat}` in its prompt made the name; the sender only picks the name. `max_running` (1–32, 2 by default) and `max_names` (1–256, 8) bound it; a name idle for seven days is unregistered; sessions cannot take such a name. `batolin status` lists this device's wildcard seats first, `batolin doctor` reports each, with a warning for a permission mode that skips confirmation, and `local.status` gives them as `wildcard_seats`. Lines on the cloud (the hub registering the name for the device holding the prefix) come next.
