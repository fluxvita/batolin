# Codex 调研记录（只读部分）

> 状态：调研记录（#35），做于 2026-12-18；§8 到 §10（读源码、实现计划、要实测的）补于 2026-12-19，macOS（Apple Silicon），`codex-cli` 0.177.3（npm 上当时最新是 0.179.0）。只做了不耗额度、不用登录、不装东西的部分：读本机程序的 `--help`，用程序自己的 `codex app-server generate-json-schema` 离线生成协议的 JSON Schema，读官方文档。本机没有登录过 Codex（`~/.codex` 里没有凭据）。每条 `codex` 命令都用临时的 `CODEX_HOME` 跑，跑完核对没有留下 `codex` 进程，临时目录随后删掉，`~/.codex` 前后不变。要耗额度、要登录的实测在 §7，还没做。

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

## 8. 读源码补充的事实

依据：`openai/codex` 仓库的 `rust-v0.179.0` 标签（`codex-rs/`），只读源码，没有装、没有跑。下面的路径都在 `codex-rs/` 下。0.177.3 的源码没有读，和本机程序对不上的地方以实测为准。

- **会话里执行的命令带会话标识**：`CODEX_THREAD_ID`（这个会话的 ID）、`CODEX_SESSION_ID`（根会话的 ID，子代理里和前者不同）、`CODEX_TOOL_CALL_ID`、`CODEX_VERSION`、`CODEX_PERMISSION_PROFILE`；在 macOS 的沙箱里另有 `CODEX_SANDBOX=seatbelt`，关网时有 `CODEX_SANDBOX_NETWORK_DISABLED=1`（`protocol/src/shell_environment.rs`、`core/src/exec_env.rs`、`core/src/spawn.rs`）。
- **hook 进程的环境**：取运行 hook 的那个 Codex 进程自己的环境（`hooks/src/registry.rs`、`hooks/src/engine/command_runner.rs`），不另加会话 ID；会话 ID 只在 stdin 的 JSON 里（`session_id`）。会话由常驻服务托管时，这就是常驻服务的环境，不是终端界面的。
- **会话记录**：`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<时间>-<会话 ID>.jsonl`，按行的 JSON；冷了 7 天的文件会被后台压成 `.jsonl.zst`（`rollout/src/lib.rs`、`rollout/src/compression.rs`）。每行 `{timestamp, type, payload}`：
  - `type` 有 `session_meta`、`response_item`、`event_msg`、`turn_context`、`compacted`、`token_usage_record` 等。
  - `response_item` 的 `payload.type`：`message`（`role` 为 `user`、`assistant`、`developer`）；工具调用 `function_call`、`custom_tool_call`、`local_shell_call`；工具结果 `function_call_output`、`custom_tool_call_output`；另有 `reasoning` 等。
  - `event_msg` 一定存下的有 `token_count`、`turn_started`、`turn_complete`、`turn_aborted`；`user_message`、`agent_message` 只在默认的 `history_mode` 为 Legacy 时存。
- **会话名**：没有从命令行起会话时给名字的办法（`thread/start` 的参数、`codex exec` 的选项里都没有），只能事后用 `thread/name/set` 或终端界面的 `/rename` 设。名字存在 SQLite（`$CODEX_HOME/state_5.sqlite` 的 `threads` 表）和 `$CODEX_HOME/session_index.jsonl`（只追加，后写的算）。`codex exec resume`、`fork` 能按名字找会话。
- **常驻服务**：
  - 托管：终端界面默认把会话交给本地常驻服务托管（`tui/src/startup_orchestration.rs`），所以别的客户端连上常驻服务就够得着人开着的会话。
  - 例外：用了 `--no-daemon`、`--profile`、除功能开关之外的 `-c` 覆盖、`--dangerously-bypass-hook-trust` 等情况时，终端界面用自己进程内的服务，别的客户端够不着（`tui/src/daemon_startup.rs` 的 `exclusion()`）。
  - socket：对外的路径是 `$CODEX_HOME/app-server-control/app-server-control.sock`，它是一个符号链接，指向 `/tmp/codex-daemon-<uid>/<哈希>`。目录是 0700、属于本用户，socket 是 0600（`app-server-transport/src/transport/unix_socket.rs`）。
  - 连法：`codex app-server proxy` 把 stdio 转给这个 socket。
  - 常驻服务的进程是 `$CODEX_HOME/packages/app-server-daemon/current/bin/codex app-server --listen unix:// …`，另有一个 `codex app-server daemon pid-update-loop` 进程。
- **经协议送进去的消息**：`thread/queue/add`、`turn/start` 送进去的消息，在会话记录里和人打的一样，是 `role: user` 的 `message`，没有标明来源的字段。唯一的标记是客户端给的 `clientUserMessageId`（记录里 `user_message` 的 `client_id`）。`turn/start` 另有 `turnTrigger`，记在 `turn_started` 的 `turn_attribution` 里；`thread/queue/add` 没有这一项。
- **`codex exec`**：
  - 提示：不给提示或给 `-` 时从标准输入读提示，`exec resume <会话 ID 或名字>` 也是。
  - 事件：`--json` 逐行输出事件：`thread.started {thread_id}`、`turn.started`、`turn.completed {usage}`、`turn.failed {error}`、`item.*`。
  - 审批：exec 收到审批请求时当场拒绝（`exec/src/lib.rs`），向人提问的请求也拒绝，什么都不等。
- **经常驻服务的审批**：服务端发出审批请求后一直等客户端回答，没有超时（`app-server/src/bespoke_event_handling.rs`）。
- **可执行文件**：npm 的 `codex` 是 `bin/codex.js`。它在较新的 Node 上用 `process.execve` 换成平台包里的原生程序 `…/vendor/<平台>/bin/codex`，进程表里只剩原生程序；较旧的 Node 和 Windows 上，`node` 进程留着做父进程。

写适配器时又读到的（同一标签，2026-12-23；除末条外都没有实测）：

- **`codex exec` 只在 git 版本库里跑**：从工作目录往上找不到 `.git`、又没带 `--skip-git-repo-check` 时，往标准错误写一句「Not inside a trusted directory …」，退出码 1（`exec/src/lib.rs` 的 `run_exec_session`；带 `--dangerously-bypass-approvals-and-sandbox` 时也不查）。它只看 `.git`，在 Codex 里信任这个目录不改变这一点。
- **选项的位置**：`-C`、`-s` 是 `exec` 的选项，要写在 `resume` 前面。`exec resume` 收到不是 UUID 的文字时当成会话名去找，找不到就开一个新会话（`exec/src/lib.rs` 的 `resolve_resume_thread_id`）。
- **一个进程可能跑好几轮**：会话设了目标（goal）时，`turn.completed` 之后同一个进程接着跑下一轮（`exec/src/lib.rs` 的 `finish_turn`）。`error` 事件可能只是重试；一轮被打断时没有结束事件，退出码 1。`turn.failed` 只有 `message`，没有错误码。
- **exec 的新会话用 Paginated 的记录方式**（`exec/src/lib.rs` 的 `thread_start_params_from_config`、`rollout/src/policy.rs`；服务端不支持时退回 Legacy）：不存 `user_message`，改存 `event_msg` 的 `item_completed`，其中 `item.type` 为 `UserMessage`，客户端给了 `clientUserMessageId` 的带 `client_id`。
- **`role: user` 的 `response_item` 不都是人说的**：Codex 把 `AGENTS.md`、环境说明等自己加的内容也记在这个角色下。
- **会话记录可能不止一份**：回退（revert）之后会话 ID 不变，另起一份 `rollout-<时间>-<会话 ID>_<记录 ID>.jsonl`，Codex 按文件名取最新的。压缩后的 `.jsonl.zst` 整份是一个帧；会话接着跑时还原成 `.jsonl`，删掉压缩的那份（`rollout/src/compression.rs`、`rollout_file_name.rs`）。
- **会话里的命令是谁的子进程**：默认情况下由托管会话的那个 Codex 进程直接起（`core/src/spawn.rs`、`exec-server/src/local_process.rs`），终端界面的会话交给常驻服务托管时，就是 `codex app-server` 的子进程。Linux 上的帮手程序（`utils/pty/src/spawn_helper_main.rs`）和 macOS 的 `sandbox-exec` 都是原地换成目标命令，不改变父进程。
- **`codex --version` 会往 `CODEX_HOME` 里写**（实测，0.177.3，一次）：在空的临时 `CODEX_HOME` 里建了 `tmp/arg0-macos/`。

## 9. 适配器的实现计划（判断，交 design 写规格）

依据是 §2 到 §5 的只读调研、§8 的源码阅读和官方文档，没有实测。这是当时的计划；后来定下的以规格 4.11「Codex」为准，和这里不同的主要有：`default_account` 是 `explicit`；`app-server` 在认调用方时算会话的进程；会话记录里「人说的话」不按 `role` 认。标「待定」的是规格要做的选择，标「待测」的要等 §10 的实测。

**宿主声明**（4.14）：
- `accounts`：`config_dir`，`account_env` 为 `["CODEX_HOME"]`（不设时 `~/.codex`）。凭据（`auth.json`）、会话、常驻服务的 socket 都按 `CODEX_HOME` 分开，一个 `CODEX_HOME` 是一个账号。
- `default_account`：倾向 `implicit`，和 Claude Code 一样：`~/.codex` 就是人日常用的那份，不像 dsh 那样另有一份要隔开的。待定。
- `instances`：`per_batch`（见下「batolin 启动的」）。
- `host_process`：
  - `exe` 为 `codex`（原生程序）和 `node`，`include_args` 认 `@openai/codex/bin/codex.js`：旧版 Node 上，`node` 进程留着做父进程。
  - `exclude_args` 为 `app-server`，排除常驻服务和它的更新进程。常驻服务托管会话，环境会传给会话里的命令和 hook，所以 `app-server` 也在 `resident_args` 里（4.11「常驻进程带进来的环境」）。
- `session_env`：`["CODEX_THREAD_ID"]`。`session_only_env` 还要加上 `CODEX_SESSION_ID`、`CODEX_TOOL_CALL_ID`、`CODEX_PERMISSION_PROFILE`、`CODEX_SANDBOX`、`CODEX_SANDBOX_NETWORK_DISABLED`。会话里的 Agent 调 `batolin` 时，命令行据 `CODEX_THREAD_ID` 填 `session_hint`（4.2），这和 Claude Code 的做法一样，比 dsh 好。
- `permission_modes`：沙箱模式 `read-only`、`workspace-write`、`danger-full-access`；`skip_permission_modes` 为 `danger-full-access`。
- `open_command`：`["codex", "resume", "{session_id}"]`。`attach_command`：待测，终端界面 `resume` 一个常驻服务里正在跑的会话，算不算接入（§10 第 6 项）。
- `start_options`：`model`。
- `transcript`：`true`（见下）。

**batolin 启动的：每批一个 `codex exec`**（和 dsh 一样）：
- 第一批：`codex exec --json -C <cwd> -s <沙箱模式> -m <模型> -`，正文从标准输入送，`thread.started` 给出会话 ID；之后每批 `codex exec resume <会话 ID> --json -`。命令里不带正文（4.11）。
- 席位的环境变量经 exec 进程的环境带进去；exec 不经常驻服务，会话里的命令拿到的就是这一份（待测：exec 确实不连常驻服务）。
- 审批：exec 收到审批请求当场拒绝，工具拿到失败的结果，模型接着做，什么都不等。这和 dsh 默认不开审批是同一个效果，batolin 不用答审批。要不被拒，席位声明选沙箱模式。
- 一轮结束：`turn.completed` 或 `turn.failed`，进程退出。`turn.failed` 的 `error.message` 按 4.16 归类，在实测看到额度、网络这几种失败的样子之前，只报一轮结束。
- 忙时再送：一批没跑完时，下一批等它结束再起（`turn`）。没有 `now`：exec 没有往进行中的一轮插消息的办法。
- 起名：`codex exec` 不能给会话起名，batolin 启动的实例靠会话 ID 认，不靠名字，不需要起名。

**人自己开的：经常驻服务**：
- 发现：适配器经 `codex app-server proxy`（`CODEX_HOME` 选账号）连常驻服务，`initialize` 时声明 `experimentalApi`，用 `thread/list` 列会话、按 `name` 为 `<line>:<席位>` 认领（4.2）。人用 `/rename` 起名。
- 够不着的：终端界面没交给常驻服务托管的会话（§8 的例外），以及常驻服务没起时的会话，batolin 看不见。`batolin doctor` 要说明这一点。
- 送：
  - 空闲：`turn/start`，对应 `turn`；
  - 一轮进行中：`turn/steer`（带 `expectedTurnId`）对应 `now`；`thread/queue/add`（实验性）对应 `turn`，排到下一轮。
  - 被动：`thread/inject_items` 只注入、不起一轮，可以做 `passive`（待测）。
  - 不用 hook 送被动消息，因为 hook 要人先信任，见下。
- 确认：每批带 `clientUserMessageId`（取这一批的 ID），在会话记录里看到 `client_id` 相同的 `user_message` 就是送到了，`confirms` 可以为 `true`（待测：Paginated 模式下不存 `user_message`）。
- 不经常驻服务的会话（`codex exec` 跑完的，或者常驻服务关着的），适配器可以像 batolin 启动的那样，用 `exec resume` 按需接续；但人正开着它的时候，不能这样做（待测：两边同时写一个会话会怎样）。

**状态**（4.7）：
- 常驻服务里的会话：从 `thread/status/changed` 合成。`idle`、`active` 对应空闲和忙；`active` 带 `waitingOnApproval` 或 `waitingOnUserInput` 时是 `blocked`；`systemError` 按 4.16。一轮的起止看 `turn/started`、`turn/completed`（`status` 为 `completed`、`interrupted`、`failed`）。
- 每批一个 exec 的：一批在跑是忙，两批之间是空闲。
- **适配器绝不回答审批**：经常驻服务连着时，服务端可能也把审批请求发给适配器这条连接（待测：发给哪些连接）。适配器不回答，等人在终端界面里答；它没有超时，不会因为适配器不答而失败。

**信号**（4.14 `observed`）：
- 问题：审批请求（`item/commandExecution/requestApproval` 的 `command`、`reason`，`item/fileChange/requestApproval`）是 `permission`，`item/tool/requestUserInput` 的 `questions` 是 `question`（`text` 取问题，`options` 取选项的 `label`）。`tool_use_id` 取 `itemId`。
- 上下文：常驻服务里的会话看 `thread/tokenUsage/updated`，`modelContextWindow` 是分母；exec 的从会话记录里的 `token_count` 事件读（待测：其中有没有窗口大小，没有时用 `session_meta` 的 `context_window`）。
- 额度：常驻服务的 `account/rateLimits/updated`，按 `CODEX_HOME` 报 `adapter.quota`（4.7）。exec 的：`token_count` 里有没有额度，待测。

**会话记录**（0036 的 `transcript`）：
- 路径从 `thread/read` 或 `thread/list` 给的 `path` 取，或按会话 ID 在 `sessions/` 下找。按行跟读，用共用的跟读器；压成 `.jsonl.zst` 的是 7 天前的会话，用 zstd 的读法（#377 已有）。
- 分类：
  - `response_item` 的 `message`：`role: user` 的是 `user`，开头是 4.6 包装的是 `batolin`；`role: assistant` 的是 `assistant`；`developer` 跳过（Codex 自己加的说明）。
  - `function_call`、`custom_tool_call`、`local_shell_call` 是 `tool_call`；`*_output` 是 `tool_result`。
  - 别的跳过。
- 格式没有版本号，换版本要重新核对。

**被动消息与 hook**：hook 要人先信任才跑（§2），`batolin start` 装了也不会马上生效。建议第一版不依赖 hook：状态和信号都从协议和 exec 的输出来，被动消息用 `thread/inject_items`。需要 hook 时（例如 4.2 的会话开始登记），`batolin start` 要告诉人去 `/hooks` 里信任它。待定。

**和 Claude Code 不同、规格要注意的**：
- 会话里没有能标出「这条是 batolin 送的」的字段，和 dsh 的 sdk、Antigravity 一样，4.6 的包装是唯一的标记。
- 常驻服务托管的会话，hook 和命令拿到的是常驻服务的环境（§8）。人开的会话里没有席位变量，靠 `CODEX_THREAD_ID` 认调用方。

## 10. 要实测才能定的（B 级）

用户定了做 rc 测试之后再测。照决定：升级到 0.179.0，由用户自己用订阅登录，hook 的信任开关只在实测的那一次调用里打开（`--dangerously-bypass-hook-trust`），不改用户的 `~/.codex`。每一项要耗额度的先当面问用户。§7 的七项照旧，另加：

1. `codex exec` 连不连常驻服务；会话里的命令拿到的是不是 exec 进程的环境（只记变量名）。
2. `exec resume` 跑一个正在终端界面里开着的会话会怎样：两边都写一份会话记录，会不会冲突。
3. 常驻服务把审批请求发给哪些连接；不回答的连接断开时，审批会不会失败。
4. `thread/inject_items` 能不能做 `passive`：注入的内容下一轮进不进上下文，在会话记录里是什么样子。
5. Paginated 模式下，会话记录里还有没有 `user_message`，`client_id` 在不在。
6. 终端界面 `codex resume <ID>` 一个常驻服务里正在跑的会话，是接入同一个，还是另开一份。
7. `token_count` 事件里有没有窗口大小和额度（既有 rollout 只读核对见 §15）。
8. `turn.failed` 在额度用完、网络错误、登录过期时的 `error.message`，用来按 4.16 归类。
9. 0.177.3 和 0.179.0 在 §8 这些点上有没有不同。
10. 终端界面的会话交给常驻服务托管时，会话里执行的命令的父进程是不是 `codex app-server`（§8 读源码是）。
11. **最要紧，先做**：真的 `codex exec` 会话里，模型执行的 `batolin` 命令按 §11 的设置能不能连上 batolin（`codex sandbox` 上 0.179.0 已和 0.177.3 一样）；Linux 上是不是一样。连不上，Codex 席位就只能收、不能回。

## 11. 沙箱和 batolin 的本机 socket（实测，2026-12-23）

macOS，`codex-cli` 0.177.3。用 Codex 自带的 `codex sandbox` 在沙箱里执行一条命令，不登录、不耗额度；`CODEX_HOME`、batolin 的数据目录、工作目录都是临时的。每种各跑一次。没有测：`codex exec` 的会话里、Linux。

0.179.0（macOS）上另外跑过两种，各一次，结果和 0.177.3 一样：默认的沙箱里连不上 batolin；按下面的三个 `-c` 放行之后连得上。下表是 0.177.3 的。

| 沙箱 | 连 unix socket | `batolin status` | 外网 |
|---|---|---|---|
| `read-only` | `EPERM` | 失败 | 不通 |
| `workspace-write` | `EPERM` | 失败 | 不通 |
| `workspace-write`，`network_access = true` | 通 | 成功 | 通 |
| `danger-full-access` | 通 | 成功 | 通 |
| `read-only`，`features.network_proxy` 加 `unix_sockets` | `EPERM` | 失败 | 不通 |
| `workspace-write`，`network_access = true`，`features.network_proxy` 加 `unix_sockets` | 通 | 成功 | 不通 |
| 权限档案：`extends = ":read-only"`，只放行 batolin 的 socket | 没单独试 | 成功 | 不通 |
| 权限档案：`extends = ":workspace"`，只放行 batolin 的 socket | 没单独试 | 成功 | 不通 |

- **默认的两种沙箱里，会话里的命令连不上 batolin。**
- 只放行一个 socket 的权限档案可以全用 `-c` 带进去，不改用户的配置文件（在 `codex sandbox` 上试的）：
  - `-c 'features.network_proxy=true'`
  - `-c 'permissions.batolin={extends=":read-only",network={enabled=true,unix_sockets={"<socket 的绝对路径>"="allow"}}}'`
  - `-c 'default_permissions="batolin"'`
- `:read-only` 的那份写不了工作目录里的文件，`:workspace` 的那份可以。
- 源码（0.179.0）和这些一致：macOS 断网的沙箱只放行清单里的 unix socket（`sandboxing/src/seatbelt.rs`）；Linux 断网时 seccomp 禁掉 `connect`，`AF_UNIX` 也算（`linux-sandbox/src/seccomp.rs`）。
- 被沙箱拒掉的命令，exec 没有当场放行的办法（§8 的审批）。`rules` 里判为允许的命令不进沙箱（`core/src/exec_policy.rs`），但那是用户自己的规则文件。

## 12. 一批没开始就退出时的样子（实测，2026-12-23）

macOS，`codex-cli` 0.179.0，临时的 `CODEX_HOME`，没有登录，不耗额度，各一次。正文写在命令行参数里，标准输入是空的；适配器用的是 `-`、正文从标准输入送，那种写法没有单独看过。

| 情形 | 退出码 | 标准错误 |
|---|---|---|
| 没有登录 | 1 | 第二行 ``Error: Not logged in. Run `codex login` or set CODEX_API_KEY.`` |
| 不在 git 版本库里 | 1 | 第二行 `Not inside a trusted directory and --skip-git-repo-check was not specified.` |

- 两种的第一行都是 `Reading additional input from stdin. Close stdin to start the turn.`，和原因无关：要逐行找，不能只看第一行。
- 原因的文字和 §8 从源码读到的一致。

## 13. 更早一轮调研里上面没有的（2026-12-12）

更早做过一轮只读的调研（0.177.3，`rust-v0.177.3` 的源码、`--help`，加上不登录就能跑的几条命令），没有合并。和上面重复的不再写；它写带 `--enable`、`--disable` 时终端界面不用常驻服务，0.179.0 里已不是这样，以 §8 为准。余下仍有用的如下。

**对照 0.179.0 的源码核对过的**：

- **会话名不要求唯一**：按名字找到几个时报「Multiple sessions match …; use a session UUID to disambiguate.」（`tui/src/named_session_lookup.rs`），不会挑一个。batolin 按名字认领遇到同名的，同样不能替人挑。
- **按会话给命令设环境变量**：`thread/start`、`thread/resume` 都有 `config`（键值形式的配置覆盖，`app-server-protocol/src/protocol/v2/thread.rs`），环境策略里有 `set`（`config/src/shell_environment_policy.rs`）。所以常驻服务托管的某一个会话，也许能用 `{"shell_environment_policy.set": {…}}` 带上自己的变量，不受常驻服务的环境影响。没有实测：生不生效，常驻服务重启后恢复的会话还带不带。
- **常驻服务继承启动它的那个进程的环境**：起它时 `setsid`，只去掉个别变量（`app-server-daemon/src/backend/pid_start.rs`）。推论：它托管的会话，用的都是第一个把它拉起来的那条命令的环境，后来从别的终端打开的界面带不进自己的环境，和 Claude Code 的后台服务一样。没有实测。
- **`codex queue` 不能带 `--no-daemon`**：报「Queuing must discover the shared server …」（`tui/src/session_queue_commands.rs`）。
- **`CODEX_SQLITE_HOME`**（或配置里的 `sqlite_home`）只把 SQLite 数据库挪走，别的还在 `CODEX_HOME`（`config/src/config_toml.rs`）。会话名在那个数据库里，按 `CODEX_HOME` 找数据库的做法遇到它会找空。

**只有 0.177.3 的依据，没有对照 0.179.0 重核的**：

- 多账号：
  - `CODEX_HOME` 必须已经存在并且是目录；空值当作没设（`utils/home-dir/src/lib.rs`）。
  - 凭据设成存进系统钥匙串时，条目的键里有 `CODEX_HOME` 真实路径的哈希，所以也按 `CODEX_HOME` 分开（`login/src/auth/storage.rs`）；MCP 服务器的 OAuth 条目不按它分（`rmcp-client/src/oauth/credential_store.rs`，没有细查）。
  - 凭据也可以来自环境变量 `OPENAI_API_KEY`、`CODEX_API_KEY`。
- 排队：
  - 消息存在 `CODEX_HOME` 下共用的 `queue_1.sqlite` 里。托管会话的进程每 10 秒查一次，会话空闲时用队首的消息开新一轮；一轮正常结束时马上查，被打断的不查（`ext/queue/src/service.rs`）。归档的、临时的会话不收。
  - 界面用自己进程内的服务时，外面连不上它，但排队仍送得到：它查的是同一个数据库。
  - 对这样一个开着的会话执行 `codex queue --resume`，会让常驻服务再加载同一个会话，两个进程同时持有它，后果没有查。
- 常驻服务把加载过的会话记在 `app-server-daemon/loaded-threads.json`，重启后照它恢复。
- 等人批准的请求不写进会话记录（`rollout/src/policy.rs`）：只看记录文件分不出「在跑」和「在等批准」，要连常驻服务。
- hook：默认超时 600 秒，`SessionEnd`、`Interrupt` 是 1 秒（最多 3 秒）；`SessionStart`、`UserPromptSubmit`、`SubagentStart` 退出码为 0 时，不是 JSON 的标准输出也加进上下文（`hooks/src/engine/`）。
- 旧的 `notify`（`config.toml`）：一轮结束后执行一次给定的程序，最后一个参数是 JSON，只有 `agent-turn-complete` 一种。

**安装**（实测）：用 fnm 时，`PATH` 上的 `codex` 属于当时那个 Node 版本，换了 Node 版本就没有了，要重装。

## 14. 席位专用端点的选项，真的 Codex 认不认（实测，2026-12-24）

macOS，`codex-cli` 0.179.0，真的 `codex exec`，模型是回环地址上的假服务：不登录、不耗额度。选项由适配器拼出（`sandboxArgs`）：每个席位一个随机名字的权限档案，加上审批、可写目录、不读规则和 `.codex` 那几项。每种一次。

| 用户自己的配置 | 席位的模式 | 新会话 | 续接 | 端点没了、改用 `-s` 续接 |
|---|---|---|---|---|
| 没有相关的 | `read-only`、`workspace-write` | 认 | 认，同一个会话 | 认，同一个会话 |
| `sandbox_mode = "danger-full-access"` | 同上 | 认，按席位的模式 | 同左 | 同左 |

- 模式从 Codex 发给模型的请求里看：都和席位声明的一致，用户配置里的 `danger-full-access` 压不过它。
- 不认的档案：退出码 1，标准错误是 ``Error: permissions profile `<名字>` cannot extend …``，会话没有开始。管理员策略不许时是什么样子，没有测。
- **没有测**：这样起的会话里，命令够不够得着那个 socket、够不够得着别的。测试用的隔离外壳本身是 macOS 的沙箱，里面不能再起一层，Codex 执行不了沙箱里的命令。固定名字、不带其余几项的写法在 `codex exec` 里测过，够得着放行的那个，够不着平常的端点。

## 15. rollout 里的 `token_count` 事件（只读查看，2027-01-01）

macOS。只读扫描本机既有的 `~/.codex/sessions/**/*.jsonl`（共 27 份含 `token_count` 的 rollout 文件、8,754 条 `event_msg` `token_count` 事件）。只读字段名和数字，不读对话正文，不起新轮次、不耗额度。

- **结构与窗口大小**：`payload.info` 里有 `model_context_window`、`last_token_usage`、`total_token_usage`、`last_usage_includes_reasoning`。`model_context_window` 在全部 **8,754 / 8,754** 条里都有（例如 `258,400`）。`token_count` 事件里没有限额或额度字段（回答 §10 第 7 项）。
- **`last_token_usage` 是单轮、`total_token_usage` 是会话累计**：以同一 rollout 的连续 4 次事件为例：

  | 事件 | `last_token_usage.total_tokens` | `total_token_usage.total_tokens` |
  |---|---|---|
  | 1 | 62,507 | 62,507 |
  | 2 | 71,360 | 133,867 |
  | 3 | 80,825 | 214,692 |
  | 4 | 93,165 | 307,857 |

  - 取上下文占用必须读 `last_token_usage`，不能读 `total_token_usage`。
- **`input_tokens` 已经包含 `cached_input_tokens`**：
  - `last_token_usage` 里有 `input_tokens`、`cached_input_tokens`、`cache_write_input_tokens`、`output_tokens`、`reasoning_output_tokens`、`total_tokens`。
  - 全部 **8,754 / 8,754 条（100%）** 满足 `cached_input_tokens <= input_tokens`，不能再把 `cached_input_tokens` 加进 `input_tokens`。
  - 其中 **8,699 / 8,754** 条满足 `total_tokens === input_tokens + output_tokens`。
  - 其余 **55 / 8,754** 条是 `input_tokens = 0`、`output_tokens = 0` 而 `total_tokens > 0`（如 `61,093`、`87,839`，对应压缩后或仅写总量的估算事件）。
- **对适配器的判断**：读 `payload.info.last_token_usage`；当 `total_tokens >= input_tokens` 时取 `total_tokens`（同时覆盖常规轮次和上面那 55 条事件），否则取 `input_tokens + output_tokens`；有正整数 `model_context_window` 时算出 `used_percentage` 并一并报 `context_window_size`、`used_tokens`，缺少窗口大小时只报 `used_tokens`，不估百分比。
- **没有测的**：磁盘上冷归档成 `.jsonl.zst` 的真实文件（本次样本都是未压缩的 `.jsonl`）；别的版本或模型提供方会不会省掉 `model_context_window`。
