---
"@fluxvita/batolin": patch
---

batolin's dsh plugin reaches batolin even when dsh will not take its `batolin` tool. Before, a refusal while registering the tool kept the plugin from connecting at all, so none of that profile's sessions were claimed, and nothing said why. The plugin now connects first. If its tool is not registered, it tells batolin why, and the reason is written to `~/.batolin/adapter-dsh.log`.

In dsh-tui, sessions you open and title `<line>:<seat>` are now claimed. The plugin now declares the dsh services it uses. Without that, dsh-tui handed it none of them, so the plugin reported every session without a title and none was claimed. Run `batolin account add --host dsh --profile <name>` again to put the new plugin into a profile it is already in, then restart dsh-tui.
