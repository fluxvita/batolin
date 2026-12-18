# Codex 调研记录（只读部分）

> 状态：调研记录（#35），做于 2026-12-18，macOS（Apple Silicon），`codex-cli` 0.177.3（npm 上当时最新是 0.179.0）。只做了不耗额度、不用登录、不装东西的部分：读本机程序的 `--help`，用程序自己的 `codex app-server generate-json-schema` 离线生成协议的 JSON Schema，读官方文档。本机没有登录过 Codex（`~/.codex` 里没有凭据）。每条 `codex` 命令都用临时的 `CODEX_HOME` 跑，跑完核对没有留下 `codex` 进程，临时目录随后删掉，`~/.codex` 前后不变。要耗额度、要登录的实测在 §7，还没做。

## 结论

- **`codex queue` 不能用：正文在命令行参数里。** 给已有会话排一条消息的命令是 `codex queue --thread <ID 或会话名> --message <TEXT>`，官方文档写明它「只接受文本」（accepts text only），没有从标准输入或文件读的办法。batolin 不把消息正文放进命令行参数：参数在进程列表里看得到，以 `-` 开头的正文会被当成选项，参数还有长度上限（4.11）。备选是 app-server 协议的 `thread/queue/add`：正文在 JSON 里，可以经标准输入送进去（§3）。它是实验性方法，能不能唤醒一个空闲的交互会话要实测（§7 第 3 项）。
- **有 app-server 协议，能读的东西很全**（§3）：会话列表（`thread/list`，带会话名 `name`、状态 `status`、来源）；会话状态变化（`thread/status/changed`）；一轮的起止（`turn/started`、`turn/completed`）；上下文用量连同窗口大小（`thread/tokenUsage/updated` 的 `modelContextWindow`，有分母）；账号额度（`account/rateLimits/updated`，两个窗口的已用百分比和重置时间）；审批请求和向人提问（带命令、原因、问题文本和选项）。
- **会话状态直接分出「等人」**：状态是 `notLoaded`、`idle`、`systemError`、`active` 之一，`active` 另带标志 `waitingOnApproval`（等审批）或 `waitingOnUserInput`（等回答）。
- **有 hook，形状和 Claude Code 的接近**（§2）：`SessionStart`、`UserPromptSubmit`、`Stop`、`PermissionRequest`、`PreToolUse`、`PostToolUse` 等，stdin 进 JSON，带 `session_id`、`turn_id`。但新的或改过的 hook 要人先信任才会跑（按 hook 的哈希记）。
- **会话有会话名**：`queue`、`archive`、`delete` 都能按会话名找，`thread/name/set` 能改名，对按名字认领有利（4.2）。
- **有一个默认自动起的本地 app-server 常驻服务**（功能开关 `daemon_auto_start`，默认开），它和唤醒空闲会话的关系要实测。

## 1. 依据

- 本机程序：`codex --help`，以及 `queue`、`exec`、`app-server`、`features list` 的帮助。
- 协议：`codex app-server generate-json-schema --out <目录>`，加 `--experimental` 再生成一份含实验性方法的。离线生成，不连网、不用登录。下面 §3 的字段名都取自这份 schema，是一手的。
- 官方文档：<https://learn.chatgpt.com/docs/hooks.md>、<https://learn.chatgpt.com/docs/developer-commands.md?surface=cli>、<https://learn.chatgpt.com/docs/app-server.md>、<https://learn.chatgpt.com/docs/config-file/config-reference.md>（旧地址 `developers.openai.com/codex/*.md` 已重定向到这里）。这几页是经网页抓取工具读的，它返回的是摘要，所以 §2 的引文是二手的，以原页为准。
- 以前的二手材料：[`host-wake-capabilities.md`](host-wake-capabilities.md) 的 Codex 部分。

## 2. hook

- **事件**：
  - 一轮之内：`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`UserPromptSubmit`、`SubagentStop`、`Stop`；
  - 每次请求模型：`PreModelRequest`、`PostModelRequest`；
  - 会话的起止：`SessionStart`、`SubagentStart`、`SessionEnd`（只对主会话）；
  - 一轮被打断：`Interrupt`。
  - schema 里的事件名清单与此一致。
- **输入**：stdin 一个 JSON 对象。共有 `session_id`、`transcript_path`、`cwd`、`hook_event_name`、`model`；各事件另有 `turn_id`、`permission_mode`、`tool_name`、`tool_use_id`、`tool_input`、`tool_response`、`prompt`、`stop_hook_active`、`last_assistant_message` 等。`PermissionRequest` 有没有 `tool_use_id`，文档没写。
- **输出**：
  - 拦下：`PreToolUse` 回 `permissionDecision: "deny"`，`PermissionRequest` 也能拒，`UserPromptSubmit` 回 `"decision": "block"`。
  - 续一轮：`Stop` 回 `"decision": "block"`，Codex 接着跑、不结束这一轮。
  - 往上下文里加内容：`additionalContext`，`SessionStart`、`SubagentStart`、`PreToolUse`、`PostToolUse`、`UserPromptSubmit` 支持。
  - 后台 hook：「Finishing a background hook doesn't start a new turn」，它的输出在下一次请求模型时、或者下一轮用户输入时才进上下文。
- **配置放在哪**：`$CODEX_HOME/hooks.json`（没设 `CODEX_HOME` 就是 `~/.codex/hooks.json`）、受信任项目的 `.codex/hooks.json`、各层 `config.toml` 里的 `[hooks]` 表、插件的 `hooks/hooks.json`、系统的 `/etc/codex/hooks.json`。不受信任的项目跳过项目级的 `.codex/`。功能开关 `features.hooks` 控制它（本机默认开）。
- **信任**：没有托管的 hook 要人先审过、信任了才跑：「new or changed hooks are marked for review and skipped until trusted」。信任按 hook 当前的哈希记，在命令行界面的 `/hooks` 里管理。`--dangerously-bypass-hook-trust` 只对那一次调用生效，不记下信任。
- **hook 进程的环境变量**：文档只写了插件 hook 的 `PLUGIN_ROOT`、`PLUGIN_DATA`（以及兼容用的 `CLAUDE_PLUGIN_ROOT`、`CLAUDE_PLUGIN_DATA`）。有没有会话 ID 之类的变量，文档没写，要实测。hook 在会话的 `cwd` 里跑。

## 3. app-server 协议

- **起法**：`codex app-server` 默认走 stdio（JSONL）；`--listen unix://` 或 `ws://`（WebSocket 标为实验性、不受支持）。子命令另有 `daemon`（管理本地常驻服务）和 `proxy`（把 stdio 转到常驻服务的 control socket）。常驻服务的 socket 放在哪，官方文档没写。
- **实验性方法**：客户端在握手时声明 `capabilities.experimentalApi: true` 才能用，否则回 `<方法> requires experimentalApi capability`。排队的那组（`thread/queue/add`、`list`、`update`、`delete`、`reorder`、`start`）都是实验性的。
- **排队**：`thread/queue/add` 的参数是 `{threadId, clientUserMessageId, input: [UserInput]}`，回 `{queuedSubmission}`；另有 `thread/queue/changed` 通知。正文在 `input` 里，不在命令行参数里。
- **往进行中的一轮插消息**：`turn/steer`，参数 `{threadId, expectedTurnId, input, …}`，没有进行中的一轮时失败。`thread/inject_items` 注入条目、不起一轮。
- **会话**：`thread/list`（可按 `cwd`、来源、是否归档等筛选）、`thread/read`、`thread/loaded/list`。会话对象的字段有 `id`、`sessionId`、`name`、`cwd`、`status`、`source`、`threadSource`、`parentThreadId`、`forkedFromId`、`path`、`turns`、`createdAt`、`updatedAt` 等。来源分 `cli`、`vscode`、`exec`、`appServer` 和几种子代理。
- **会话状态**：`notLoaded`、`idle`、`systemError`、`active`；`active` 带 `activeFlags`，取 `waitingOnApproval`、`waitingOnUserInput`。变化时发 `thread/status/changed {threadId, status}`。
- **一轮**：`turn/started`、`turn/completed`，都带 `{threadId, turn}`。一轮的状态是 `inProgress`、`completed`、`interrupted`、`failed`。
- **上下文**：`thread/tokenUsage/updated {threadId, turnId, tokenUsage}`，`tokenUsage` 有 `last`、`total`（各有 `inputTokens`、`cachedInputTokens`、`outputTokens`、`reasoningOutputTokens`、`totalTokens`）和 `modelContextWindow`。有分母，上下文用量的百分比算得出来（4.7 `signals.context`）。
- **额度**：`account/rateLimits/read`，以及 `account/rateLimits/updated {rateLimits}`。`rateLimits` 有 `primary`、`secondary` 两个窗口，各有 `usedPercent`、`resetsAt`、`windowDurationMins`，另有 `rateLimitReachedType`、`planType` 等。
- **等人**：
  - 审批：服务端发 `item/commandExecution/requestApproval`（带 `command`、`reason`、`cwd`）、`item/fileChange/requestApproval`、`item/permissions/requestApproval`。
  - 向人提问：`item/tool/requestUserInput`，带 `questions`，每项有 `question`、`header`、`options`（各有 `label`、`description`）。
- **hook**：`hooks/list`；通知 `hook/started`、`hook/completed`，带这次运行的事件名、状态、来源路径。

## 4. 命令行

- `codex exec`：无头跑一轮；`exec resume <ID>` 续接；`-C <目录>`、`-s <沙箱模式>`、`--json`、`--ephemeral`、`--ignore-user-config`、`--dangerously-bypass-approvals-and-sandbox`、`--dangerously-bypass-hook-trust` 等。
- `codex queue`：见结论第一条。另有 `--resume`：排完队后在本地常驻服务或 `--remote` 指定的服务上续接这个会话。
- `codex agents`：浏览、切换会话的界面，类似 `claude agents`；不支持 `--no-daemon`。
- `codex resume`、`fork`、`archive`、`unarchive`、`delete`：按会话 ID 或会话名，ID 优先。
- 功能开关（`codex features list`，共约 250 项）：`hooks` 稳定、默认开；`daemon_auto_start` 稳定、默认开；`tui_extensions_statusline` 实验性、默认关。

## 5. 本机数据

- `CODEX_HOME` 没设时是 `~/.codex`。凭据在 `$CODEX_HOME/auth.json`（文件存凭据时），功能开关存在 `$CODEX_HOME/config.toml`。
- 没登录时，跑上面这些命令只在 `CODEX_HOME` 里建了 `tmp/arg0-macos`。会话的存放（数据库、记录文件）要等登录、跑过一轮后才看得到，见 §7。

## 6. 对适配器的含义（判断，待实测确认）

- **送消息**：不用 `codex queue --message`。可能的路：
  - 适配器经 `codex app-server proxy`（或常驻服务的 socket）连上，声明 `experimentalApi`，调 `thread/queue/add`，正文在 JSON 里经标准输入走；
  - 一轮进行中用 `turn/steer`（对应 `now`），空闲时排队（对应 `turn`）。
- **状态**：从 `thread/status/changed` 和 `turn/started`、`turn/completed` 合成，不必轮询会话列表；`waitingOnApproval`、`waitingOnUserInput` 直接对应 `blocked` 和 4.7 的 `question`。
- **信号**：上下文和额度都从协议读，不用 status line。
- **被动消息**：照 Claude Code 的做法，用 `UserPromptSubmit` hook 在一轮开头取；hook 的信任要人确认一次，`batolin start` 要把这一步告诉人。
- **认领**：按会话名 `<line>:<席位>` 认领（`thread/list` 的 `name`）。

## 7. 没有测的，以及实测计划

要登录（由用户自己登录）、要耗额度的，每一项都先当面问用户；hook 优先放临时工作区的项目级配置，或每次调用时用开关打开，不改用户的 `~/.codex`。

1. `codex exec --json` 跑一轮：输出里的会话 ID 和事件形状；hook 的输入字段、hook 进程的环境变量名（只记名字）；会话名怎么设、列表里怎么显示；会话存在哪里。
2. `exec resume <ID>`：在同一个会话里再跑一轮。
3. 交互界面空闲时，经常驻服务的 `thread/queue/add`（正文走标准输入）能不能起一轮；常驻服务在和不在两种情况。
4. 排进去的消息在对话记录里外面包着什么，用来定 `host_tags`（4.6）；`turn/steer` 插进进行中一轮的边界。
5. 要人批准、向人提问时，会话状态和通知的实际样子。
6. 常驻服务的 socket 在哪、谁能连（权限）；同一个会话两个客户端同时连时的行为。
7. `PermissionRequest` 的输入有没有 `tool_use_id`；hook 进程里有没有会话 ID 之类的环境变量。
