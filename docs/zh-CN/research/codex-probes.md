# Codex 实测记录

> 状态：第一轮，不登录（2026-12-12，Codex CLI 0.177.3，macOS arm64）。账号登录暂缓，所以这一轮只有不需要会话的部分是实测的；其余来自读源码（GitHub `openai/codex`，tag `rust-v0.177.3`，提交 `58a34cd`）和 `--help`。每一条都标明来源：**实测**、**源码**（读代码，附路径和行号，相对 `codex-rs/`）、**帮助**（`codex <子命令> --help` 的输出）。需要真实会话才能回答的，列在 §12「待登录后实测」。源码会随版本变，行号只对这个 tag 成立。

## 结论

- **送消息进一个会话，Codex 自带两条路**（源码）：
  - `codex queue --thread <id|名字> --message <文字>` 把一条用户消息存进队列，会话空闲时（一轮结束时，或每 10 秒检查一次）由托管它的进程开新一轮。这对应 4.6 的 `turn`，不是 `now`。
  - app-server 的 `turn/steer` 把输入送进正在进行的一轮。
- **默认有一个常驻进程托管全部会话**（源码）：每个 `CODEX_HOME` 一个 app-server daemon，交互式 TUI 只是它的客户端。它监听 `$CODEX_HOME/app-server-control/app-server-control.sock`，协议是 unix socket 上的 WebSocket，帧是类 JSON-RPC 的文本。列会话、读状态、开新一轮、steer、中断、收事件都走这条连接。
- **认出调用方用环境变量，不靠进程关系**（源码）：agent 跑的命令带 `CODEX_THREAD_ID`（会话 id）。会话由 daemon 托管时，命令的祖先进程是 daemon，不是用户看到的那个 TUI。
- **多账号靠 `CODEX_HOME`**（实测、源码）：它把配置、凭据、会话记录、数据库、daemon 的 socket 整个挪走，对应 Claude Code 的 `CLAUDE_CONFIG_DIR`。
- **会话可以命名**（源码）：TUI 的 `/rename`，或 app-server 的 `thread/name/set`。名字不要求唯一，按名字找到多个时报错。
- **有 hook**（源码）：14 种事件，其中 `SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`SubagentStart` 能往模型的输入里加文字；`Stop` 能让这一轮接着做。

## 1. 依据

- 源码：`git clone --depth 1 --branch rust-v0.177.3 https://github.com/openai/codex.git`，只读，没有构建，也没有运行源码树里的任何东西。
- 帮助：已安装的 0.177.3 二进制对 `codex --help` 以及 `queue`、`resume`、`exec`、`agents`、`fork`、`features`、`app-server`、`remote-control`、`sandbox`、`debug` 各子命令的 `--help` 输出。
- 功能开关：`codex features list`（实测），列出 249 个开关、所处阶段和生效值。与本记录有关的几个：`hooks` 稳定、开；`daemon_auto_start` 稳定、开；`steer` 已移除（行为固定为开）；`wake_on_agent_messages`、`agent_message_board` 开发中、关。

## 2. 环境

- 安装（实测）：`npm install -g @openai/codex@0.177.3`。Node 由 fnm 管理（v26.13.1），装进 `~/.local/share/fnm/node-versions/v26.13.1/installation/lib/node_modules/@openai/codex`；真正的可执行文件在它下面的 `node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex`。`PATH` 上的 `codex` 是 fnm 为每个 shell 生成的链接，**换了 Node 版本就没有了**，要在新版本下重装。这和 batolin 自己在 nvm、fnm 下的情况一样，上手文档要写明。
- 入口（源码）：`codex-cli/bin/codex.js` 是一个 Node 小程序。它设好 `CODEX_MANAGED_BY_NPM=1`（或 PNPM、BUN）和 `CODEX_MANAGED_PACKAGE_ROOT`，然后在 macOS、Linux 上用 `process.execve` 把自己换成原生程序，不留 Node 进程（`codex-cli/bin/codex.js:218-243`）。
- `CODEX_HOME`：本轮所有命令都设成本会话临时目录下的一个目录，没有碰真实的 `~/.batolin`。

## 3. 配置目录与多账号

**实测**：
- 装好后第一次运行 `codex --version` 时没有设 `CODEX_HOME`，它建了 `~/.codex`，里面只有 `tmp/arg0-macos/codex-arg0<随机>/`：一个 `.lock` 和 `apply_patch`、`applypatch` 等指向原生程序的符号链接。没有配置、没有凭据。也就是说，连 `--version` 都会写 home 目录。
- 设了 `CODEX_HOME` 再运行，同样的 `tmp/` 写到了 `CODEX_HOME` 下，`~/.codex` 里没有新内容。

**源码**：
- 只认一个变量 `CODEX_HOME`；它必须已经存在并且是目录，空值当作没设；默认 `~/.codex`（`utils/home-dir/src/lib.rs:13-62`）。另有 `CODEX_SQLITE_HOME`（或配置里的 `sqlite_home`）只挪 SQLite 数据库（`state/src/lib.rs:151`）。
- `CODEX_HOME` 下的东西：
  - `config.toml`；`<名字>.config.toml` 是 `-p` 叠加的配置；`hooks.json`；`requirements.toml`、`managed_config.toml`、`rules/`、`skills/`、`plugins/`、`memories/` 等。
  - `auth.json`：登录凭据（`cli_auth_credentials_store = "file"`，默认）。设成 `keyring` 时存进系统钥匙串，服务名 `Codex Auth`，键是 `cli|<CODEX_HOME 真实路径的 sha256 前 16 位十六进制>`（`login/src/auth/storage.rs:307-320`），所以也是按 `CODEX_HOME` 分开的。
  - `sessions/YYYY/MM/DD/rollout-<时间>-<会话 id>.jsonl`：会话记录（`rollout/src/list.rs:420`）；`archived_sessions/`。
  - `session_index.jsonl`：会话名字的追加记录（`rollout/src/session_index.rs:23-48`）；`history.jsonl`：输入历史。
  - SQLite：`state_5.sqlite`（`threads` 表：id、记录文件路径、cwd、`name`、来源、审批与沙箱设置等）、`queue_1.sqlite`（`codex queue` 的待发消息）、`thread_history_1.sqlite`、`logs_2.sqlite` 等。
  - daemon：`app-server-control/app-server-control.sock`（0600）、`app-server-startup.lock`、`app-server-daemon/`（`daemon.pid`、`settings.json`、`loaded-threads.json`）（`app-server-transport/src/transport/mod.rs:56-73`）。
  - `log/codex-tui.log`；`tmp/arg0-<系统>/`。
- 凭据也可以来自环境变量 `OPENAI_API_KEY`、`CODEX_API_KEY`（`login/src/auth/manager.rs:1062-1063`）。
- **两个账号并排运行**：各用一个 `CODEX_HOME`，凭据、会话、数据库、daemon socket、钥匙串键都分开。`CODEX_HOME` 之外按账号区分的只有一样：MCP 服务器 OAuth 的钥匙串条目不按 `CODEX_HOME` 分（`rmcp-client/src/oauth/credential_store.rs:378`，没有细查）。

## 4. 会话的列出与认出

**源码**：
- 会话（代码里叫 thread）的 id 是 UUIDv7（`protocol/src/thread_id.rs:11-37`），也是记录文件名的最后一段。另有一个 `SessionId`，是一组子代理共享的根会话 id。
- 列出：app-server 的 `thread/list`（可按 cwd、是否归档、来源、搜索词过滤）、`thread/loaded/list`（这个进程里已加载的）、`thread/read`（带 `status`）；不走 app-server 时可以读 `state_5.sqlite` 的 `threads` 表或扫 `sessions/`。
- 名字：TUI 的 `/rename`（`tui/src/slash_command.rs:32,105`），或 `thread/name/set`。存在 `threads.name` 和 `session_index.jsonl`（后写的为准）。去掉首尾空白后不能为空，**不要求唯一**：按名字找到多个时报「Multiple sessions match …; use a session UUID to disambiguate」（`tui/src/named_session_lookup.rs:25-39`）。
- `--thread <X>`（`queue`、`resume` 等）：X 能解析成 UUID 就按 id；否则在没归档的会话里找显示名完全等于 X 的，显示名是名字，没有名字时是第一条用户消息（`tui/src/session_queue_commands.rs:97-126`）。
- agent 跑的命令拿到的环境变量（`protocol/src/shell_environment.rs:5-8`、`core/src/exec_env.rs:16-60`）：
  - `CODEX_THREAD_ID`：这个会话的 id；环境策略是 `include_only` 时也照加。
  - `CODEX_SESSION_ID`：根会话 id（子代理共享）。
  - `CODEX_TOOL_CALL_ID`、`CODEX_VERSION`、`CODEX_PERMISSION_PROFILE`、`CODEX_SANDBOX=seatbelt`（在沙箱里时）。
  - 没有一个变量说明「这台机器上的哪个账号」；`CODEX_MANAGED_BY_NPM` 只说明程序是怎么装的。
- hook 从 stdin 拿到会话 id（字段 `session_id`，值是 thread id）；hook 进程的环境里有没有 `CODEX_THREAD_ID` 没有查清。MCP 服务器拿不到会话 id。

## 5. 扩展点：hook 与 notify

**源码**：
- 事件（`hooks/src/lib.rs:29-44`）：`PreModelRequest`、`PostModelRequest`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`SessionStart`、`SessionEnd`、`UserPromptSubmit`、`SubagentStart`、`SubagentStop`、`Stop`、`Interrupt`。
- 配置：某一层 `config.toml` 里的 `[hooks]`，或同一层旁边的 `hooks.json`（`hooks/src/engine/discovery.rs:176-195,393-454`）。形状和 Claude Code 的几乎一样：`{"hooks": {"PreToolUse": [{"matcher": "^Bash$", "hooks": [{"type": "command", "command": "…", "timeout": 10}]}]}}`。处理方式除了 `command` 还有 `mcp_tool`、`prompt`、`agent`。默认超时 600 秒，`SessionEnd`、`Interrupt` 是 1 秒（最多 3 秒）。
- hook 有一个按条记下的信任状态，`--dangerously-bypass-hook-trust` 跳过它（`discovery.rs:876-925`）。没被信任的 hook 怎么处理没有查清，先按「不运行」看待，要实测。
- stdin 是 JSON：共有字段 `session_id`、`transcript_path`（记录文件）、`cwd`、`hook_event_name`、`model`、`permission_mode`、`turn_id`；`SessionStart` 带 `source`，`UserPromptSubmit` 带 `prompt`，`Stop` 带 `stop_hook_active`、`last_assistant_message`。
- 输出能做的：
  - 往模型的输入里加文字：`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`SubagentStart` 的 `hookSpecificOutput.additionalContext`；`UserPromptSubmit`、`SessionStart`、`SubagentStart` 退出码 0 时，非 JSON 的 stdout 也当作加给模型的文字。
  - `Stop` 返回 `{"decision": "block", "reason": …}` 或退出码 2（stderr 非空）时，这一轮不结束，`reason`（或 stderr）当作反馈接着做。
  - `SessionEnd`、`Interrupt` 不能阻止也不能加文字。
- 旧的 `notify`（`config.toml` 的 `notify = ["程序", "参数"…]`）：一轮结束后、`Stop` hook 之后调一次，把一个 JSON 作为最后一个参数传入：`{"type": "agent-turn-complete", "thread-id", "turn-id", "cwd", "input-messages", "last-assistant-message"}`（`hooks/src/legacy_notify.rs`）。只有这一种事件。

## 6. 唤醒与送消息

**源码**：
- `codex queue --thread <X> --message <文字> [--resume]`（`cli/src/queue_cmd.rs`、`ext/queue/src/service.rs`）：
  - 经 daemon（或进程内嵌的 app-server）调 `thread/queue/add`，消息存进 `queue_1.sqlite`。归档的、临时的会话不收。
  - 托管这个会话的进程每 10 秒查一次队列（`service.rs:134`），会话空闲时用队首的消息开新一轮（`turn_trigger: "queue"`）；一轮结束时（中断造成的空闲除外）也会立刻查（`service.rs:658-680`）。正在进行的一轮不会被打断，消息等到这一轮结束。
  - 会话没被任何进程加载时，消息留在数据库里；带 `--resume` 时，`queue` 让 daemon 加载这个会话，由 daemon 在后台跑这一轮（`tui/src/session_queue_commands.rs:151-196`）。
  - 所以它对应 batolin 4.6 的 `turn`：空闲时最多约 10 秒后开新一轮，忙时排到这一轮之后。
- `turn/steer`（`app-server-protocol/src/protocol/common.rs:1177`）：参数 `threadId`、`expectedTurnId`、`input`，把输入送进正在进行的那一轮。这是 `now` 的候选。
- `turn/start`：在空闲的会话上开新一轮。会话正忙时调它会怎样，没有查。
- `thread/inject_items`（`common.rs:983-988`、`v2/thread.rs:1968-1972`）：「Append raw Responses API items to the thread history without starting a user turn」，参数 `threadId`、`items`（原始的 Responses API item）。不开新一轮，下一轮模型就能看到。这是 `passive` 的候选，比 hook 更直接；送进去的 item 在界面上怎么显示、模型怎么看待来源，要实测。
- 这些都要连 `app-server-control.sock`，先发 `initialize`（实验性方法要带 `experimentalApi: true`）。

## 7. 轮次与状态

**源码**：
- 会话状态（`app-server-protocol/src/protocol/v2/thread.rs:1851-1868`）：`notLoaded`、`idle`、`systemError`、`active`。`active` 带标记：`waitingOnApproval`、`waitingOnUserInput`。状态只在内存里，由托管的进程算出（`app-server/src/thread_status.rs:432-461`），经 `thread/status/changed` 推送，`thread/read`、`thread/list` 也给。数据库里没有状态列。`notLoaded` 只是说这个进程没加载它。
- 一轮的状态：`inProgress`、`completed`、`interrupted`、`failed`；通知 `turn/started`、`turn/completed`。
- 记录文件（`sessions/…/rollout-….jsonl`）里有 `task_started`、`task_complete`、`turn_aborted` 等事件（`rollout/src/policy.rs:140-160`），但**等人批准的请求不写进去**（`policy.rs:195-245`）。所以只看记录文件分不出「在跑」和「在等批准」，要连 daemon 才知道。
- 等人批准时，daemon 向客户端发请求（`item/commandExecution/requestApproval` 等），由客户端回答。另一个客户端连上来能不能收到这些请求和事件，没有查清。

## 8. 后台与无界面会话

**源码**：
- daemon（`app-server-daemon`）：交互式 `codex` 启动时，如果 `daemon_auto_start` 开着（默认开）、而且没有排除它的选项，就先起 daemon，再作为客户端连上去（`tui/src/startup_orchestration.rs:663-742`）。排除的情况包括 `--no-daemon`、`-c`、`--enable`、`--disable`、`-p`、`--dangerously-bypass-hook-trust` 等（`tui/src/daemon_startup.rs:74-138`）。也可以手动 `codex app-server daemon start|stop|restart`。
- daemon 的启动：以 `codex app-server … --managed-daemon` 起一个子进程，`setsid()` 脱离终端，**继承启动它的那个进程的环境**（`app-server-daemon/src/backend/pid_start.rs:100-170`）。agent 跑命令时用的是托管进程的环境（`protocol/src/shell_environment.rs:80-84`）。推论：daemon 托管的会话，用的是第一个启动 daemon 的那条命令的环境；之后从另一个终端、带着不同环境打开的 TUI，不会把它的环境带给命令。这和 Claude Code 的后台服务一样（见 `claude-code-probes.md`），需要实测确认。
- `codex exec`：非交互，不用 daemon，在自己的进程里嵌一个 app-server（`exec/src/lib.rs:858,1136`），所以命令用的是 `exec` 那条命令的环境。`--json` 输出 JSONL 事件：`thread.started`（带会话 id）、`turn.started`、`turn.completed`、`turn.failed`、`item.*`、`error`。`codex exec resume <id|--last> [提示]` 续接一个会话（帮助；没有细看代码）。`--ephemeral` 不写会话文件。
- 不起 TUI、也不起 `exec` 进程的后台会话：起 daemon，再经 socket 调 `thread/start`、`turn/start`；或者对已有的会话用 `codex queue --resume`。
- **按会话给命令设环境变量**：`thread/start` 和 `thread/resume` 都有参数 `config`（键值形式的配置覆盖，`v2/thread.rs` 的 `ThreadStartParams`、`ThreadResumeParams`），由 `load_with_overrides` 叠在这个会话的配置上（`app-server/src/request_processors/thread_processor.rs:1532-1554`），和命令行的 `-c` 是同一个机制。agent 跑命令时用的环境策略取自这个会话自己的配置（`core/src/session/mod.rs:1156`），策略里有 `set`（`config/src/shell_environment_policy.rs:23`）。所以 `config: {"shell_environment_policy.set": {"变量": "值"}}` 应当能让 daemon 托管的某一个会话的命令带上它自己的变量，不受 daemon 的环境影响。只读了代码：要实测它是否生效，以及 daemon 重启后按 `loaded-threads.json` 恢复的会话还带不带这个覆盖。
- **不用 daemon 的会话**（`--no-daemon`，或者带了 `-c`、`-p` 等排除 daemon 的选项，§8）：会话跑在 TUI 自己的进程里，进程里嵌的 app-server 没有对外的监听（源码里没找到），所以外面的程序**连不上它**，`turn/steer`、`thread/inject_items`、`thread/read` 都用不了。`codex queue` 仍然能送到：`queue` 不许带 `--no-daemon`（报「Queuing must discover the shared server」，`tui/src/session_queue_commands.rs:40-44`）；它先找正在运行的 daemon，找不到就在自己的进程里嵌一个 app-server（`tui/src/session_archive_commands.rs:276-297`）；无论哪种，消息都写进 `CODEX_HOME` 下共用的 `queue_1.sqlite`。TUI 进程里的队列监视同样每 10 秒查这个数据库，发现是自己加载的会话就在空闲时开新一轮（`ext/queue/src/service.rs:130-230`）。续接用 `codex resume <id>` 或 `codex exec resume <id>`，不依赖 daemon。风险：对一个 TUI 自己加载着的会话执行 `codex queue --resume`，会让 daemon 再加载同一个会话，两个进程同时持有它，后果没有查。

## 9. 信任与权限

**源码**：
- 审批策略：`untrusted`、`on-request`（默认，`on-failure` 是它的别名）、`granular`、`never`；命令行 `-a` 只收 `on-request` 和 `never`。
- 沙箱：`read-only`（默认）、`workspace-write`、`danger-full-access`（`-s`）。
- 全部跳过：`--dangerously-bypass-approvals-and-sandbox`。
- 目录信任：`config.toml` 的 `[projects."<路径>"] trust_level = "trusted" | "untrusted"`。TUI 第一次进一个目录时弹出确认（`tui/src/onboarding/directory_trust.rs`）。`exec` 不弹：不在 git 仓库里又没带 `--skip-git-repo-check` 时直接退出 1；`--trust` 把这个目录记为可信（`exec/src/lib.rs:586-609,1117-1122`）。

## 10. 模型

**源码**（只是推断，没有价格数据）：
- 内置的模型列表在 `models-manager/models.json`（15 项），实际列表从服务端取，缓存在 `models_cache.json`。
- 默认模型是按优先级排在第一个、账号能用的那个（内置列表里是 `gpt-6.3-astra`）。
- 最便宜的：按描述，`gpt-6-luna` 是「Fast and affordable model for easier tasks」。实测时用 `-m gpt-6-luna`，以登录后实际列出的为准。`codex queue` 不能指定模型，用会话自己的。

## 11. 进程关系

**源码**：
- npm 装的入口在 macOS、Linux 上 `execve` 成原生程序，不留 Node 进程。
- 原生程序是一个二进制带全部子命令。daemon 模式下，一个脱离终端的 `codex app-server … --managed-daemon` 托管这个 `CODEX_HOME` 的全部会话，另有一个更新用的进程。没有看到每个会话一个进程。
- agent 跑的命令：托管进程 → shell（`bash -lc …`）；在沙箱里时中间多一层 `/usr/bin/sandbox-exec`。daemon 模式下祖先止于 daemon，沿进程关系找不到用户看到的 TUI。认出命令属于哪个会话，靠 `CODEX_THREAD_ID`。

## 12. 待登录后实测

1. `CODEX_HOME` 能不能把登录凭据也隔开（登录后看 `auth.json` 是否在 `CODEX_HOME` 下、`~/.codex` 是否不变）。
2. 两个 `CODEX_HOME` 各起一个 daemon、各跑一个会话，互不干扰。
3. 交互式会话的进程树：TUI、daemon 各是哪个进程，命令的祖先是谁；命令拿到的 `CODEX_THREAD_ID` 等变量。
4. `codex queue`：空闲时多久开新一轮；忙时是否排到这一轮之后；TUI 里怎么显示由队列开的一轮；`--resume` 对没加载的会话。
5. `turn/steer` 和 `turn/start`：在进行中的一轮里送入的时机，在忙的会话上调 `turn/start` 的结果。
6. 第二个客户端连 daemon：能不能收到别的客户端那个会话的 `thread/status/changed`、`turn/*`，以及审批请求。
7. hook：`SessionStart` 的 `additionalContext` 是否进到模型的输入；`Stop` 的 block；没被信任的 hook 怎么处理；hook 进程的环境里有没有 `CODEX_THREAD_ID`。
8. `notify` 的真实载荷。
9. daemon 的环境：先从一个终端起 daemon，再从带不同环境的终端开 TUI，命令拿到的是哪个环境。
10. 目录信任提示，以及 `exec` 在没信任的目录里的行为。
11. 最便宜模型的实际名字和能不能用。
12. 按会话的环境变量：`thread/start` 带 `config: {"shell_environment_policy.set": {…}}` 后，这个会话的命令能不能拿到这些变量；`thread/resume` 带同样的覆盖时是否生效；daemon 重启、按 `loaded-threads.json` 恢复会话后还在不在。这一项决定 batolin 启动的实例能不能经环境变量带凭据。
13. 不用 daemon 的会话：`codex queue` 能不能送到、多久送到；外面确实连不上它（`turn/steer`、`thread/inject_items`、`thread/read` 都不行）；`codex queue --resume` 对它会怎样（daemon 再加载同一个会话）；`codex resume <id>` 续接。

## 13. 对适配器的含义（判断）

- **batolin 启动的实例怎么带凭据**：如果 §12 第 12 项实测成立，可以在 `thread/start` 里用 `shell_environment_policy.set` 给这个会话的命令带上席位名和凭据，和其他宿主一样经环境变量；否则只能在启动时记下 thread id，之后按 `CODEX_THREAD_ID` 对上实例。
- **不用 daemon 的会话**能被 `codex queue` 送到（`turn`），但 `now`、`passive`（`turn/steer`、`thread/inject_items`）和状态都拿不到。适配器要么要求会话由 daemon 托管，要么对这类会话只声明 `turn`。
- **会话列表与状态**：连 daemon 的 socket，用 `thread/list`、`thread/read` 和 `thread/status/changed`。`waitingOnApproval` 正好对应 batolin 的「等人批准」；只看记录文件做不到这一点。
- **认出调用方**：用 `CODEX_THREAD_ID`，不能像 Claude Code 那样沿进程关系找宿主进程（daemon 托管全部会话）。4.2 的认定要支持「按会话变量认出」这条路。
- **送达方式**：`turn` 用 `codex queue`（或直接 `thread/queue/add`）；`now` 用 `turn/steer`；`passive` 用 `thread/inject_items`（不开新一轮），或者 `SessionStart`、`UserPromptSubmit` 的 `additionalContext`（和 Claude Code 的做法一样）。
- **账号**：`account_env` 是 `CODEX_HOME`。默认账号是 `~/.codex`。
- **会话名**：有 `/rename`，名字不唯一；batolin 按名字认领的做法可以照用，但同名时 Codex 自己会拒绝按名字找。
- **daemon 的环境继承**和 Claude Code 的后台服务是同一类问题，上手文档的写法可以沿用。
