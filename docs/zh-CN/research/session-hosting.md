# batolin 拉起的会话放在哪：后台、终端还是自己持有

> 状态：调研材料和建议，方案由维护者和用户定。读取日期：2026-12-14。
>
> 核对方式：经网页抓取读官方文档和公开仓库。抓取工具会转述页面，所以引文是转述后的，不是逐字的。「未找到」表示在读过的一手来源里没找到，没有推测。Claude Code 的部分另对照本仓库自己的实测（`claude-code-probes.md`）。

## 问题

batolin 现在把它拉起的席位起成 Claude Code 的后台会话（`claude --bg`，4.11），人要看，用 Claude Code 自己的 `claude attach`。有人看到 T3、Orca 这类工具像是「在前台启动会话」，问 batolin 要不要也这样。

## 结论

- 查到的两个工具都不是「在人的终端里前台运行」：
  - T3 Code 由它自己的服务器进程持有 Agent，Claude 走 Claude Agent SDK；
  - Orca 由它自己的后台守护进程持有每个 Agent 的终端。
  
  两者都让会话在桌面程序退出后继续跑，看和接手都在它们自己的界面里。
- 「在前台」的观感来自它们的界面：一打开就看得到每个 Agent 在做什么。batolin 要的是同一件事，即「看得到」，不是换一种托管方式。0.1.1 网页界面的「进入」（4.13）已经给出这一点：点一下就在终端里接入会话。
- 建议：**保持现状**，用 0.1.1 的「进入」满足「看得到」。用了之后人仍想要「起在一个终端窗口或 tmux 里」，再把它作为可选的起法，和 0.3.0 的别的适配器一起做（见文末）。

## 几种做法

| 做法 | 会话放在哪，谁持有 | 管理程序退出或崩溃后 | 重启电脑后 | 人怎么看、怎么接手 | 例子 |
|---|---|---|---|---|---|
| 宿主的后台服务 | Claude Code 的后台服务（supervisor），每个会话一个 Claude Code 进程 | 不受影响：会话属于宿主的后台服务，和 batolin 无关 | 正在跑的停下，对话在磁盘上；48 小时内有进展的显示为失败，接入或回复时从存下的对话重启 | 宿主自己的 `claude attach`、`claude agents`；可以分离再接入，分离不停会话 | batolin 现在的做法 |
| 自己的守护进程持有 PTY | 工具自己的后台守护进程 | 桌面程序退出：会话照跑；程序崩溃：守护进程留着会话，下次启动接回；完全退出才结束会话 | 守护进程随电脑一起没了，Agent 要重新跑，工作目录、标签页和回滚内容恢复 | 工具自己的界面里的终端标签；没找到在 Agent 自己的命令行里接手的办法 | Orca |
| 自己的服务器用 SDK 驱动 | 工具自己的服务器进程，Claude 走 Claude Agent SDK，Codex 走 app-server，别的走 ACP | 本机的服务器随桌面程序的最后一个窗口关闭；要无人值守，装成系统的后台服务 | 后台服务在 Linux 上可以开机启动（要开 lingering），macOS 上登录时启动 | 工具自己的桌面、网页、手机界面；没找到用 `claude --resume` 接手的办法 | T3 Code |
| tmux | tmux 服务器，每个 Agent 一个 tmux 会话 | 不受影响：会话属于 tmux 服务器 | tmux 服务器没了，会话也没了 | `tmux attach`，或者工具里的接入；分离不停会话 | claude-squad |

### Claude Code 的后台会话

来源：https://code.claude.com/docs/en/agent-view （研究预览）。

- `claude --bg "<提示>"` 起一个直接进后台的会话，`claude agents` 列出它们，`claude attach <id 或名字>` 在当前终端接入；分离不会停掉会话。
- 后台服务（supervisor）在第一次把会话放到后台、或者第一次打开会话列表时启动；关掉终端或会话列表，会话照跑。
- 电脑睡眠时会话保留、醒来继续；关机或重启会停掉正在跑的会话，对话留在磁盘上，48 小时内有进展的显示为失败，接入或回复时从存下的对话重启。
- 后台服务退出时，macOS 和 Linux 上约一分钟内没有新的服务接上，会话就停；`claude agents` 会再起一个。
- 空闲约一小时、没人接入的会话，进程会被停掉以省资源，对话留在磁盘上。
- 本仓库的实测（`claude-code-probes.md`）：`--settings` 能和 `--bg` 一起用，batolin 借此给实例带上 hook，不改用户的设置文件；`claude stop` 之后 `claude --bg --resume <会话 ID>` 续接，会话 ID 不变。

### T3 Code

仓库：https://github.com/pingdotgg/t3code （MIT）。说明里称自己是「coding agent 的开源控制面」，支持 Claude Code、Codex、OpenCode、Antigravity 等，以及任何 ACP Agent。

- 服务器持有 Agent 进程、终端、git、检查点和持久的状态（`docs/internals/01_architecture.md`）。服务器依赖 `@anthropic-ai/claude-agent-sdk` 和 `node-pty`，不依赖 tmux（`apps/server/package.json`）。Codex 走仓库里的 app-server 包，别的 Agent 走 ACP 或各自的包。Claude 那一路的适配代码没读到，未找到。
- 本机的服务器随桌面程序的最后一个窗口关闭；要不开终端也一直在线，装成用户自己的后台服务：Linux 上开了 lingering 时开机启动、注销后还在，macOS 上登录时启动、注销时停（`docs/user/remote-access.md`、`docs/user/background-service.md`）。
- 一个服务器，桌面、网页、手机几个界面看同一批对话；把对话交给另一个 Agent 时，是把历史作为消息带过去，不是原生的续接（`docs/user/portable-handoffs.md`）。
- 用 `claude --resume` 打开它起的会话：未找到。
- 跨设备：Agent 总在宿主机上跑，各界面是遥控器；连法有它自己的中转、局域网配对、Tailscale 和 SSH（`docs/user/remote-access.md`）。

### Orca

仓库：https://github.com/stablyai/orca （MIT），文档：https://orca.dev/docs 。说明里称它是「一群并行 Agent 的开发环境」，跑任何终端里的命令行 Agent。另有一个同名的 Go 项目（`orca-cli/orca`）是经 MCP 协调 Agent 的，不是这里说的那个，没有读。

- 每个任务一个 git worktree、一个 Agent 终端、一个浏览器标签。终端由后台守护进程持有，不用 tmux（https://orca.dev/docs/model/session-restore 、https://orca.dev/docs/terminal ）。
- 退出程序（Cmd-Q）时 Agent 在后台继续；程序崩溃时守护进程留着会话，下次启动接回；选「彻底退出」才结束会话；电脑重启或守护进程死掉，Agent 进程就没了，worktree、标签页和回滚内容恢复，Agent 要重新跑。
- 在 Agent 自己的命令行里接手它起的会话：未找到。
- 跨设备：配对的远端 Orca 服务器、任意 SSH 主机、云上的虚拟机；经 SSH 时远端装一个受管的 Orca 服务器，终端留在远端，笔记本上关了 Orca 它们也在（https://orca.dev/docs/ssh ）。

### claude-squad（tmux）

仓库：https://github.com/smtg-ai/claude-squad 。读了说明和 `session/tmux/tmux.go`。

- 每个会话 `tmux new-session -d -s claudesquad_<名字> -c <worktree> <程序>`，各有一个 git worktree；接入是在一个 PTY 里起 `tmux attach-session`，Ctrl-Q 分离，分离不停会话；关掉是 `kill-session`。
- 依赖 tmux 和 gh。会话属于 tmux 服务器，比 claude-squad 自己活得久；tmux 服务器没了或者重启，会话就没了。没写支持哪些操作系统。

## 对 batolin 来说

按问题里的几项比：

- **batolin 自己不持有会话，这是 §1「不做壳」的结果**：batolin 启动的实例要能用宿主原生的方式打开来看和接手。宿主后台服务满足它：`claude attach` 就是宿主自己的方式。Orca、T3 Code 的做法正相反，会话只在它们自己的界面里看和接手。batolin 要走它们的路，就得自己持有进程、自己做界面，这是 0027（经 ACP 持有的席位）讨论的那条例外，只适合没人看着的会话。
- **batolin 的本机进程重启**（升级、`local stop`，会话也能触发，0025）：后台服务里的会话不受影响，本机进程起来后重新认领（4.14）。如果改成 batolin 自己持有 PTY，本机进程一重启会话就断，或者要像 Orca 那样另起一个常驻的守护进程，相当于再造一个宿主的后台服务。
- **无人值守**（另一台电脑上有消息才启动，0.2.0 起）：后台服务不要终端，成立。开在终端窗口里要有登录的桌面会话；tmux 不要桌面，但要装 tmux。
- **跨设备进入**：0.1.1 的「进入」对别的设备上的席位只显示「在那台设备上用这条命令进入」。几种做法在这一点上一样，都要人到那台机器上或者经它的界面去接入；batolin 不做远程界面（§1）。
- **重启电脑**：几种做法都会停掉正在跑的会话。Claude Code 的后台会话对话留在磁盘上、接入时续接；batolin 的启动器按 4.8 再拉起 `run` 为 `always` 的席位。
- **适配器能力声明和席位声明**：保持现状不用改。加一个可选的起法（终端窗口或 tmux）的话，席位声明要多一个字段（例如 `start.view`），适配器要声明这种起法怎么起、怎么认领、怎么接入。用 tmux 时，会话是交互式的，按 4.2 按名字认领，等于把「人打开的会话」那一套用在 batolin 起的会话上。
- **macOS、Linux 上的可行性**：后台服务两边都有。终端窗口：macOS 有 `open -a Terminal`，Linux 要猜桌面环境（4.13「进入」已经遇到同样的问题）。tmux：两边都要另装，macOS 默认没有。

## 建议

1. **保持现状**：batolin 拉起的会话照旧是宿主的后台会话。它满足「不做壳」，不受 batolin 本机进程重启的影响，无人值守也成立。
2. **「看得到」由 0.1.1 的「进入」给出**：网页界面上每个席位一个「进入」，点了就在终端里用宿主自己的方式接入（4.13，#252 已写进规格）。这正是用户在 T3、Orca 里看到的那种体验里最要紧的一点，而且不用改会话的托管方式。
3. **可选的前台起法，等用过「进入」再定**：如果用了之后人仍想要「batolin 起的会话一开始就在一个终端窗口或 tmux 里」，把它作为席位声明里的一个可选起法，和 0.3.0 的别的适配器一起做。先做 tmux（不要桌面，无人值守也成立），终端窗口作为 tmux 之上的「再开一个窗口接入」，不另做一套托管。
4. **不做**：batolin 自己持有 PTY 或常驻的守护进程（Orca 的做法）。它违反「不做壳」，要再造一个宿主后台服务做的事，换来的只是界面上的一个终端标签。
