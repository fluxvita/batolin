# 席位状态的来源：Claude Code 与 Antigravity

> 状态：调研记录（#279），2026-12-14。§1.5 是 Claude Code 2.1.330 上的实测（用户同意，`claude -p`，临时目录，只记事件名和字段名）。Claude Code 部分以官方文档为准（statusline、hooks 两页），另读了本机一个会话记录文件的字段名和 token 数（不读内容）；Antigravity 部分来自它的官方 hooks、headless 文档、实测记录 [`antigravity-probes.md`](antigravity-probes.md)，以及它程序里的名字（只看名字）。标「待实测」的是需要开会话、耗额度的，还没做。

适配器能从宿主读到哪些「席位在做什么」的信息、怎么读，给 design 设计 0.2.2 的状态字段用。

## 总表

| 项 | Claude Code | Antigravity |
|---|---|---|
| 等人：权限询问 | `PermissionRequest` hook，带 `tool_name`、`tool_input`，询问一出现就触发；`Notification`（`notification_type: permission_prompt`）在询问等了约 6 秒后触发，只有一句 `message` | 没有对应的事件；运行状态只有 `IDLE`、`RUNNING`、`BUSY`、`CANCELING`，没有「等人」。命令行无头时批不了的调用直接被拒，不会等 |
| 等人：问问题 | `PreToolUse`（`tool_name: AskUserQuestion`），`tool_input.questions[]` 有 `question`、`header`、`options[].label/description`、`multiSelect` | `PreToolUse`（工具 `ask_question`），参数里有问题（字段名待实测） |
| 等人：被回答或取消 | 待实测（`AskUserQuestion` 只在交互会话里有，§1.5）；权限询问被拒时没有 `PostToolUse`，`-p` 的结果里有 `permission_denials` | 待实测 |
| 上下文用量 | status line 输入的 `context_window`：`used_percentage`、`remaining_percentage`、`context_window_size`、`total_input_tokens` 等，有分母；会话记录里每条回复的 `usage`（只有分子） | 命令行 `-p` 的 JSON 输出里的 `usage`（各类 token 数，只有分子）；程序内部有 `ContextWindowUsage`，没有公开出口 |
| 额度 | status line 输入的 `rate_limits`：5 小时、7 天两个窗口的 `used_percentage` 和 `resets_at`（只对 Pro、Max、Ultra 订阅，或设了花费上限的网关；第一次 API 响应之后才有） | 命令行的 `agy usage`：按模型组分开的 5 小时、每周两个窗口的剩余百分比和重置时间（§2，实测）。撞上时的报错待实测 |
| 后台任务 | `Stop` hook 的 `background_tasks`（每项 `id`、`type`：`shell`、`subagent`、`monitor` 等，`status`）；`SubagentStart`、`SubagentStop` 事件 | `Stop` hook 的 `fullyIdle`；对话摘要表的 `not_fully_idle`；没有任务清单 |

## 1. Claude Code

### 1.1 等人

- **权限询问**：`PermissionRequest` 在 Claude Code 要问人批准一个工具时触发，输入有 `tool_name`、`tool_input`（与 `PreToolUse` 相同，没有 `tool_use_id`），MCP 工具另有 `mcp_server`，可选 `permission_suggestions`。它是「询问出现的那一刻」的信号；`Notification` 的 `permission_prompt` 要等约 6 秒，只带一句 `message`，没有工具和参数。沙箱命令的网络请求不触发 `PermissionRequest`，只有 `permission_prompt` 通知。
- **问问题**：`AskUserQuestion` 在 `PreToolUse` 里可见（matcher 列表里有它），问题文本和选项都在 `tool_input.questions` 里。
- **被回答或取消**：文档里能找到的只是：`PreToolUse` 可以返回带 `answers` 的 `updatedInput` 替人回答。回答后有没有 `PostToolUse`、被拒或取消时有什么信号，**待实测**。
- `Notification` 的 `idle_prompt`：回复结束约 60 秒后人还没输入时触发。

### 1.2 上下文

- **status line 的输入**（有分母）：`context_window.used_percentage`、`remaining_percentage`、`context_window_size`、`total_input_tokens`、`total_output_tokens`、`current_usage`（`input_tokens`、`output_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens`）。`used_percentage` 是相对自动压缩的窗口（关掉自动压缩时相对 `context_window_size`）。会话早期可能是 `null`，`/compact` 之后 `current_usage` 可能是 `null` 或全 0。另有 `exceeds_200k_tokens`（固定阈值，与实际窗口无关）。
- **更新时机**：会话开始（含续接）时一次，之后每来一条新的 assistant 消息、`/compact` 结束、权限模式改变等时再跑，防抖 300 ms；可以设 `refreshInterval`（秒，最小 1）。主会话空闲时（例如等后台子代理）事件可能停下来。文档**没有说**后台或无头（`-p`）会话跑不跑 status line，**待实测**。
- **会话记录**（`~/.claude/projects/<项目>/<会话>.jsonl`）：每条 assistant 记录的 `message.usage` 有 `input_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens`、`output_tokens` 等；三项输入加起来就是那次请求的上下文大小。只有分子：窗口大小要按模型另算。每次 API 响应写一次（同一个响应的几块内容重复同一组数）。格式不在公开文档里。
- hook 的输入不带 token 数。

### 1.3 额度

- status line 输入的 `rate_limits.five_hour`、`rate_limits.seven_day`：`used_percentage`（0 到 100）和 `resets_at`（Unix 秒）；网关设了花费上限时另有 `rate_limits.spend_limit`（`used_percentage`、`resets_at`、`used_usd`、`limit_usd`、`period`）。没有剩余量的绝对值。
- 只对 Pro、Max、Ultra 订阅（或设了花费上限的网关）出现，会话里第一次 API 响应之后才有；窗口过了 `resets_at` 就不再给。
- `Notification` 另有 `quota_auto_resume_fired`、`quota_auto_resume_stale`、`quota_auto_resume_disabled` 三种（撞上额度后的自动续跑），具体含义**待实测**。

### 1.4 后台任务

- `Stop` 和 `SubagentStop` 的输入带 `background_tasks`（每项 `id`、`type`、`status`，以及按类型的 `description`、`command`、`agent_type` 等）和 `session_crons`。数一下数组长度就是在跑的任务数；只在每轮结束时给。
- `SubagentStart`（`agent_id`、`agent_type`）和 `SubagentStop` 标出子代理的起止；后台子代理启动时 `PostToolUse` 的 `tool_response` 里 `status` 为 `async_launched`。
- 后台 shell 自己没有起止事件，只在 `background_tasks` 里出现。

### 1.5 实测（`claude -p`，2.1.330）

- **权限询问**：一条要批准的 Bash 命令，`-p` 下没人批准。`PreToolUse` 之后 `PermissionRequest` 照样触发，输入有 `tool_name`、`tool_input`（`command`、`description`）、`permission_mode`、`permission_suggestions`、`session_id`、`transcript_path` 等；命令随即被拒，没有 `PostToolUse`；`-p` 的 JSON 结果里 `permission_denials` 列出被拒的调用（`tool_name`、`tool_use_id`、`tool_input`）。
- **`AskUserQuestion`**：`-p` 会话里没有这个工具（模型找不到它），所以被回答、被取消的信号在 `-p` 里测不了，要在交互会话里测。
- **后台任务**：让会话起一个后台 shell（`sleep 20`）和一个后台子代理，然后结束这一轮：
  - `PostToolUse`：后台 Bash 的 `tool_response` 有 `backgroundTaskId`；后台子代理的有 `agentId`、`isAsync`、`status`、`outputFile`。
  - `SubagentStart`、`SubagentStop` 都触发；`SubagentStop` 的 `background_tasks` 列出两项（`type` 为 `subagent` 和 `shell`，`status` 都是 `running`）。
  - 每个 `Stop` 的 `background_tasks` 列出还在跑的（先是那个 shell，最后为空）。
  - `-p` 不在第一轮结束时退出：后台任务完成的通知又开了新的一轮（各有一个 `UserPromptSubmit` 和 `Stop`），一共 3 个 `Stop`，最后一个的 `background_tasks` 为空才退出。

### 1.6 status line 只有一个槽位

`context_window`、`rate_limits` 只在 status line 的输入里有，而 status line 是设置里的一个命令（`statusLine`），一个会话只有一个，平时是用户自己的。batolin 要拿这些数，有三条路：

| 办法 | 覆盖 | 代价 |
|---|---|---|
| 包一层：batolin 装的 `statusLine` 命令把 stdin 原样转给用户原来的命令，输出它的结果，同时记下要的字段 | 交互会话和后台会话（下面实测），只要设置里用的是它 | 要改用户设置里的 `statusLine`（接入命令的例外，4.13），用户原来的命令要记下、卸载时还原；用户之后自己改 `statusLine` 就把它覆盖掉；每次刷新多一层进程 |
| 只对 batolin 拉起的实例注入：拉起时 `--settings` 里带 batolin 的 `statusLine` | batolin 拉起的后台实例（下面实测会跑） | 不碰用户设置；人自己开的会话拿不到；那个实例在界面里显示的是 batolin 的 status line，不是用户的（后台实例平时也看不到它） |
| 不读 status line | 无 | 上下文只能从会话记录的 `usage` 估（只有分子），额度读不到 |

实测（2.1.330，用户同意）：
- `claude -p` 不跑 status line（`--settings` 里设了也不跑）。
- `claude --bg --name … --settings <文件>`（batolin 拉起席位的方式）跑：设了 `refreshInterval` 2 秒时一轮里跑了 9 次，输入里有 `context_window`（`used_percentage`、`remaining_percentage`、`context_window_size`、`current_usage`、`total_input_tokens`、`total_output_tokens`）和 `rate_limits`（`five_hour`、`seven_day`）。
- 所以「只对拉起的实例注入」能覆盖 batolin 拉起的席位；「包一层」才能覆盖人自己开的会话。
- 顺带：后台服务没在跑时，第一个 `claude --bg` 会把它拉起，之后所有后台会话都用拉起它的那条命令的环境（[`claude-code-probes.md`](claude-code-probes.md) §12.3）。batolin 的启动器已经避开了这一点：命令只带基础变量和 `CLAUDE_CONFIG_DIR`（`launch.ts` 的 `commandEnv`），实例的凭据和席位变量只经 `--settings` 的 `env` 给那一个会话。本次实测是手工直接执行的 `claude --bg`，带着测试自己的环境；它拉起的服务在测试会话停掉后已退出，没有留下。

## 2. Antigravity

- **等人**：
  - 运行状态（对话摘要表 `conversation_summaries.status`）的取值只有 `CASCADE_RUN_STATUS_IDLE`、`RUNNING`、`BUSY`、`CANCELING`、`UNSPECIFIED`，没有「等人」。
  - hook 没有权限询问的事件。`PreToolUse` 的返回能决定 `ask` 或 `force_ask`，但询问出现、被回答都没有通知。命令行无头时，批不了的工具调用被软拒，不会停下来等人。
  - 问问题是工具 `ask_question`，`PreToolUse` 能看到它的调用，参数字段名**待实测**。
- **上下文**：命令行 `-p` 的 JSON 输出有 `usage`（`input_tokens`、`output_tokens`、`thinking_tokens`、`cache_read_tokens`、`total_tokens`），只有分子，每轮结束时给。hook 的输入不带 token 数。程序内部有 `ContextWindowUsage`、`ContextWindowMetadata`，没有公开出口。
- **额度**：命令行有 `agy usage` 子命令（`--help`：「Show account quota usage」）。用户同意后跑了一次（`agy` 1.5.30，只记形状，用户的数值没有记）：
  - 退出码 0，标准输出 4 行，标准错误为空，很快返回；不是 JSON，帮助里也没有 JSON 一类的选项。
  - 每行用制表符分成 4 列：模型组（`Gemini Models`、`Claude and GPT models`）、窗口（`Weekly Limit Remaining`、`Five Hour Limit Remaining`）、剩余百分比（整数加 `%`）、重置时间（ISO 8601 的 UTC 时间）。剩余 100% 的那一组重置时间为空，看起来是还没开始计时。
  - 和 Claude Code status line 的 `rate_limits` 是同一类信息，但按模型组分开，报的是剩余，不是已用。
  - 程序里另有 `QuotaInfo`、`RemainingQuota`，以及 `QUOTA_EXHAUSTED`、`CAPACITY_EXHAUSTED` 等错误类别。撞上时 `-p` 的输出长什么样、`agy usage` 在用完时输出什么、多久更新一次、换账号时怎样，以及跑它本身花不花额度，都**待实测**。
- **后台任务**：`Stop` 的 `fullyIdle`（是否还有在跑的东西）、对话摘要表的 `not_fully_idle`。没有任务清单或计数。子代理是工具 `invoke_subagent`，`PreToolUse`、`PostToolUse` 看得到；摘要表里子对话有 `parent_conversation_id`、`nesting_depth`。

## 3. 待实测（耗额度，先问用户）

- Claude Code：`AskUserQuestion` 被回答、被拒时 hook 收到什么（要交互会话）；交互会话里包一层的做法（没有实测）；`quota_auto_resume_*` 通知。
- Antigravity：`ask_question` 的参数；额度撞上时的报错；`agy usage` 在额度用完时的输出、更新频率、本身花不花额度。
