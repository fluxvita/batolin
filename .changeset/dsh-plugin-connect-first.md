---
"@fluxvita/batolin": patch
---

batolin's dsh plugin reaches batolin even when dsh will not take its `batolin` tool. Before, a refusal while registering the tool kept the plugin from connecting at all, so none of that profile's sessions were claimed, and nothing said why. The plugin now connects first. If its tool is not registered, it tells batolin why, and the reason is written to `~/.batolin/adapter-dsh.log`.
