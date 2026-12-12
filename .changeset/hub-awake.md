---
"@fluxvita/batolin": patch
---

Groundwork: the LAN hub asks the machine not to sleep while idle for as long as it runs (5.11): on macOS with `/usr/bin/caffeinate -i -w <pid>`, on Linux with `systemd-inhibit --what=idle` around `tail --pid` (both from /usr/bin or /bin only). Closing the lid or sleeping by hand still sleep. `hub start --allow-idle-sleep` makes no request; each `hub start` records its choice in `hub.json` (the latest holds), which a hub started alongside the local process follows. A request that cannot be made does not keep the hub from running: `hub status` and `hub.log` say why.
