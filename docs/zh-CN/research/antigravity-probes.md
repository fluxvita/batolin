# Antigravity 实测记录

> 状态：实测记录（#110），做于 2026-12-14，macOS（Apple Silicon）。桌面应用 Antigravity 2.40.0，命令行 `agy` 1.5.30。官方文档读取于同一天。只测了一次，换版本可能变。凭据类文件只记位置，没有打开、复制或修改；没有改用户的 Antigravity 设置和全局配置，hook 放在临时工作区里，或经用户同意临时放进 `~/.gemini/config/plugins/batolin/`，试完删除。耗额度的每一项都先当面问过用户。

## 结论

- **两种入口，两份数据。** 桌面应用（「AGY Hub」）和命令行 `agy` 是两个程序：应用的数据在 `~/.gemini/antigravity`，命令行的在 `~/.gemini/antigravity-cli`，两者共用 `~/.gemini/config`（插件、skill、全局 hook）和系统钥匙串里的登录凭据（`agy` 装好就是已登录状态）。
- **会话以对话 ID（UUID）区分**，存在 `<数据目录>/brain/<对话 ID>/`、`conversations/` 等处。
- **有 hook，形状和 Claude Code 的接近**（[官方文档](https://antigravity.google/docs/hooks.md)）：事件 `SessionStart`、`PreToolUse`、`PostToolUse`、`PreInvocation`、`PostInvocation`、`Stop`，stdin 进 JSON、stdout 出 JSON。`SessionStart`、`PreInvocation`、`PostInvocation` 能往对话里注入系统消息或用户消息（`injectSteps`），`Stop` 能让 agent 在同一轮里接着做（`decision: "continue"`）。实测：命令行 `-p` 下这些 hook 都触发，hook 进程的环境里有 `ANTIGRAVITY_CONVERSATION_ID`。
- **无头和续接只有命令行有。** `agy -p` 跑一轮就退出，`--output-format json` 给出对话 ID、状态和回复；`--conversation <ID>` 续接同一个对话；`--input-format stream-json` 在一个进程里跑多轮，每轮的开始和结束都有事件。
- **batolin 自己的插件目录会被加载**：`~/.gemini/config/plugins/<名字>/hooks.json`，放进去就生效，不需要安装步骤（§4）。
- **对话标题可读**：`conversation_summaries.db` 的 `title` 列。应用和命令行各有一份，要两份都读（§3）。
- **桌面应用里，`PreToolUse` hook 回 `{}` 会把工具调用拦下**，和文档说的「不写 `decision` 就是 allow」不一致（§6）。
- **给运行中的对话送消息**：应用自带 `agentapi`（`language_server agentapi`），有 `new-conversation`、`send-message`、`get-conversation-metadata`。它要 `ANTIGRAVITY_LS_ADDRESS` 和 `ANTIGRAVITY_CSRF_TOKEN`：在对话里跑的命令环境里有；从外部用，就要读中枢记在 `~/.gemini/antigravity/daemon/hub_<pid>.json` 里的令牌。对话在运行时收到的消息，作为这一轮里的一步「Message from self」出现，不另开一轮（§6）。
- **同一个对话可以由两个进程接着写**：交互的 `agy --conversation <ID>` 开着时，另一个 `agy -p --conversation <ID>` 照样跑完一轮，记录按先后排成一条；开着的那个界面不会实时显示另一边的这一轮（§5）。

## 1. 依据

- 官方文档：<https://antigravity.google/docs/hooks.md>、<https://antigravity.google/docs/cli/headless.md>，以及安装脚本 <https://antigravity.google/cli/install.sh>。
- 本机安装的程序：应用包里的文件名、命令行入口的 `--help`、二进制里出现的环境变量名（只看名字）。
- 实测：§4、§5（命令行）、§6（桌面应用，用户在应用界面上操作）。

## 2. 环境与安装

- 桌面应用：`/Applications/Antigravity.app`，2.40.0。运行时起一个中枢进程 `Contents/Resources/bin/language_server --standalone --subclient_type hub …`，下面挂一个 Node 的 sidecar。
- 命令行 `agy`：用户同意后照官方方式安装（先下载 `install.sh` 读过，再执行保存下来的那份）。装了这些，卸载照此反着做：
  - 二进制 `~/.local/bin/agy`（1.5.30，约 278 MB），会在平时运行时自己在后台更新；
  - `~/.cache/antigravity/staging`（安装后为空）；
  - `~/.zshrc` 末尾追加了两行：`# Added by Antigravity CLI installer` 和 `export PATH="~/.local/bin:$PATH"`；
  - 首次运行生成 `~/.gemini/antigravity-cli/`；
  - 卸载：删二进制、删 `.zshrc` 那两行、删 `~/.gemini/antigravity-cli` 和 `~/.cache/antigravity`，再 `agy logout`（清钥匙串里的凭据）。
- `agy login --status`：`Signed in (Google OAuth).`，退出码 0。

## 3. 会话怎么被发现

- **桌面应用**（`~/.gemini/antigravity`）：每个对话一组按 UUID 命名的文件：`conversations/<ID>.db`、`brain/<ID>/`、`annotations/<ID>.pbtxt`、`presence/<ID>.lock`；另有 `conversation_summaries.db`。中枢进程记在 `daemon/hub_<pid>.json`（字段 `pid`、`httpsPort`、`httpPort`、`lsVersion`、`csrfToken`；本次看到的那份写的 pid 已不是正在跑的中枢，可能是上一次运行留下的）。
- **命令行**（`~/.gemini/antigravity-cli`）：`brain/<ID>/`、`conversations/<ID>.db`、`presence/<ID>.lock`、`conversation_summaries.db`、`cli.log` 等。`presence/<ID>.lock` 在进程跑完后仍在、为空，「正在用」要看锁有没有被持有，不能只看文件在不在（未实测）。会话记录在 `brain/<ID>/.system_generated/logs/transcript.jsonl`（官方文档），每行一步，字段 `type`（`USER_INPUT`、`PLANNER_RESPONSE` 等）、`step_index`、`status`、`source`、`created_at`、`content`。
- **对话摘要表**：应用和命令行的数据目录里各有一份 `conversation_summaries.db`，表 `conversation_summaries` 的列相同，`app_data_dir` 列写明对话属于哪个程序（`antigravity`、`antigravity-cli`）。命令行那份里也有应用的对话，但不全：在应用里新开的对话只出现在应用那份里，所以要两份都读、按对话 ID 合并。列有 `conversation_id`、`title`、`preview`、`step_count`、`last_modified_time`、`workspace_uris`、`status`（`CASCADE_RUN_STATUS_IDLE`、`RUNNING`、`BUSY`、`CANCELING`）、`not_fully_idle`、`killed`、`parent_conversation_id`、`nesting_depth`、`last_user_input_time` 等。库是 WAL 模式，宿主一直开着它；读的一方以只读方式打开，不能用 `immutable=1`：那样会忽略 WAL 里宿主还没合并进主文件的内容，读到旧的。只读打开时 `-shm`、`-wal` 不在的话 SQLite 会建出来，宿主自己打开时也是这两个文件。表里有用户的对话内容（`preview`），读的一方只该取要用的列。`title` 可以由人设成 `<line>:<seat>`：本机就有一个应用对话标题是这种形式。
- **共用**（`~/.gemini/config`）：`config.json`、`mcp_config.json`、`plugins/`、`skills/`、`projects/<ID>.json`、全局 hook `hooks.json`（官方文档；本机没有这个文件）。
- **账号**：一个登录（Google OAuth），存在系统钥匙串里，应用和命令行共用。没有像 Claude Code 的 `CLAUDE_CONFIG_DIR` 那样按目录分账号的做法；`agy` 有 `--settings`（只对这一次运行生效、不存盘）。

## 4. hook（命令行实测）


临时工作区里放 `.agents/hooks.json`，六个事件都挂同一个脚本，脚本只记事件名、stdin 的字段名、自己环境里 `ANTIGRAVITY*` 变量的名字、工作目录，回 `{}`。

| 运行 | 触发的事件（按顺序） |
|---|---|
| `agy -p "…" --output-format json`（新对话，1 轮） | `SessionStart`、`PreInvocation`、`PostInvocation`、`Stop` |
| `agy -p "…" --conversation <ID>`（续接，1 轮） | `PreInvocation`、`PostInvocation`、`Stop`（`SessionStart` 不再触发） |
| `--input-format stream-json`，一个进程 2 轮 | `SessionStart`，然后每轮一组 `PreInvocation`、`PostInvocation`、`Stop` |

- 各事件 stdin 的字段名和官方文档一致。共有的：`conversationId`、`rootConversationId`、`workspacePaths`、`transcriptPath`、`artifactDirectoryPath`、`modelName`、`lastUserInput`、`hookEventName`、`cwd`。`PreInvocation`、`PostInvocation` 另有 `invocationNum`、`initialNumSteps`；`Stop` 另有 `executionNum`、`terminationReason`、`error`、`fullyIdle`、`continuationActive`。
- hook 进程的环境里有 `ANTIGRAVITY_CONVERSATION_ID`（只看了名字）；工作目录是 `hooks.json` 所在的目录。
- 提示词都不调用工具，所以命令行里 `PreToolUse`、`PostToolUse` 没有触发，没测（桌面应用见 §6）。
- **插件目录**：经用户同意，在 `~/.gemini/config/plugins/batolin/` 临时放了 `plugin.json` 和 `hooks.json`（`SessionStart`、`PreInvocation`、`Stop`），在一个没有 `.agents/` 的工作区里跑一轮 `agy -p`：三个事件都触发，hook 进程的工作目录是这个插件目录；没有任何安装或登记的步骤。测完删除，`plugins/` 恢复原样。用临时 `HOME` 隔离不可行：那样 `agy` 找不到登录（钥匙串的条目按用户而不是按 `HOME`），在调用模型之前就报 `authentication required`。

## 5. 无头与续接（命令行实测）

- `agy -p "<提示>" --output-format json`：一行 JSON，含 `conversation_id`、`status`（`SUCCESS`）、`response`、`num_turns`、`duration_seconds`、`usage`，退出码 0。
- `--conversation <ID>`：续接同一个对话，`conversation_id` 不变，`num_turns` 累计到 2。
- `--input-format stream-json --output-format stream-json`：stdin 每行一个 `{"event":"user","message":{"content":"…"}}`，同一个进程跑了 2 轮。输出先是 `init`（含 `conversation_id`、`cwd`、`permission_mode`、`tools`），然后是 `step_update`：每轮一个 `user_input`（DONE），再一个 `agent_response`（ACTIVE，然后 DONE），每轮结束一个 `result`。关掉 stdin 进程就退出。
- 权限：无头时没法问人，按设置里的模式决定，批不了的工具调用被拒（运行继续，stderr 上说明）。本次的提示词不调用工具，没碰到。
- **两个进程写同一个对话**：用户在自己的终端里 `agy --conversation <ID>` 打开测试对话（历史照常显示，「进入」一个会话可行），开着不动；这边 `agy -p … --conversation <ID>` 照样成功（`num_turns` 3），hook 照常触发。开着的界面没有显示这一轮。用户随后在开着的界面里发一轮，也正常回答。会话记录按先后是一条：PONG、PONG again、这边的一轮、界面里的一轮，没有互相覆盖或分叉。

## 6. 桌面应用（用户在应用界面上操作）

临时工作区里放 `.agents/hooks.json`（同 §4 的记录脚本），用户在应用里打开这个工作区、开一个对话。

- **`PreToolUse` 回 `{}` 被当成拒绝**：第一次两轮里，agent 要执行命令（`run_command`）都被拦下，报 `tool call denied by pre-tool hook:`，原因为空。hook 记录显示 `PreToolUse` 照常触发、拿到 `toolCall`（`id`、`name`、`args`），脚本回的是 `{}`、退出码 0。官方文档说不写 `decision` 就是 `allow`，这里不是。命令行里没有测到工具调用，不知道是否一样。
- 把 `PreToolUse`、`PostToolUse` 从 `hooks.json` 里去掉，用户在同一个对话里重发：
  - 对话里执行的命令拿到的变量（只打印名字）：`ANTIGRAVITY_AGENT`、`ANTIGRAVITY_AGENTAPI_EXE`、`ANTIGRAVITY_APP_DATA_DIR`、`ANTIGRAVITY_CONVERSATION_ID`、`ANTIGRAVITY_CSRF_TOKEN`、`ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_LS_VERSION`、`ANTIGRAVITY_PROJECT_ID`、`ANTIGRAVITY_SOURCE_METADATA`、`ANTIGRAVITY_TRAJECTORY_ID`。
  - hook 进程的环境里有 `ANTIGRAVITY_CONVERSATION_ID` 和 `AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP`；事件和字段名与命令行一样。这次重发时又触发了一次 `SessionStart`，可能是 `hooks.json` 改过，原因没查。
  - `agentapi send-message "$ANTIGRAVITY_CONVERSATION_ID" '<消息>'`（对话给自己发）：第一次退出码 1，agent 读了应用自带的 `agentapi` 的 `SKILL.md` 后重试，退出码 0，输出 `{"response":{"sendMessage":{"recipientId":"<对话 ID>","content":"<消息>"}}}`。消息作为这一轮里的一步「Message from self」出现在对话里，agent 看得到；hook 记录里这一轮照常以 `Stop` 结束，之后没有新的一轮。
- 没测：给一个**空闲**的对话 `send-message` 会不会唤醒它开新的一轮（这次是对话正在运行时发给自己）。

## 7. 对适配器的含义（判断）

- **发现**：按数据目录下 `brain/`、`conversations/` 的 UUID 找对话；应用和命令行要分别看两个数据目录。标题、状态（`status`、`not_fully_idle`、`killed`）从 `conversation_summaries.db` 只读地取，只取要用的列。正在跑的对话可以从 `presence/<ID>.lock` 有没有被锁住判断，待核实。
- **一轮的开始和结束**：hook 足够。`PreInvocation` 在每次模型调用前触发，不是每轮一次，判断「一轮开始」要用 `invocationNum` 为 0 那一次；`Stop` 是一轮结束。命令行的 `stream-json` 输出另有每轮的开始和结束事件。
- **送消息**：
  - 一轮开始时送：`PreInvocation`（`invocationNum` 为 0 时）返回 `injectSteps` 带上消息，和 Claude Code 适配器的 hook 做法对应。
  - 空闲时送、把对话唤醒：命令行能用 `agy -p "<消息>" --conversation <ID>` 开新的一轮（无头，每次一个进程），对话被人在终端里开着时也可以（§5）；桌面应用里的对话，只有 `agentapi send-message` 这条路，运行中收到的作为当前轮的一步，空闲时会不会唤醒没测（§6）。
  - `agentapi` 从外部用，要读中枢的 CSRF 令牌，等于适配器读宿主的凭据。取舍：能唤醒应用里的对话、和应用的界面一致；代价是读宿主凭据，令牌的存放方式不在公开文档里、随时可能变。是否这样做属于适配器设计，本记录不替它决定。
- **会话身份**：hook 和对话里的命令都有 `ANTIGRAVITY_CONVERSATION_ID`，相当于 Claude Code 的会话变量，可以用来认出调用方是哪个对话。
- **账号**：只有一个登录，没有按目录分账号，所以「一个账号一个配置目录」的模型对它不成立，适配器声明要另想。
- **hook 装在哪**：batolin 自己的插件目录 `~/.gemini/config/plugins/batolin/` 可以用（§4），不用改用户的 `~/.gemini/config/hooks.json`。不要挂 `PreToolUse`；要挂的话必须明写 `decision`，否则桌面应用会把每个工具调用都拦下（§6）。
- **进入一个会话**：`agy --conversation <ID>` 在终端里交互地接上，历史照常显示（§5）。

## 8. batolin 的插件（真机实测）

用户同意后，在用户机器上装了 batolin 自己的插件（`account add --host antigravity`，写进 `~/.gemini/config/plugins/batolin/`），hook 指向一个临时数据目录里的开发构建，Claude Code 的自带适配器关掉，测完用 `account rm --host antigravity` 拿掉。插件装着时，用户别的对话也会跑这些 hook，指向的临时数据目录里没有它们的席位，只会「什么都不做」。

- **经 shell 执行**：`hooks.json` 里的命令每个参数都用单引号包，只有经 shell 执行才跑得起来。实测里 SessionStart 的 hook 把对话登记成了席位，所以 Antigravity 是经 shell 执行这些命令的。
- **登记**：`agy -p` 时进程环境里带 `BATOLIN_SEAT=fe`，hook 继承这个环境，在 SessionStart 时把这个对话登记成席位 `fe`，`host` 为 `antigravity`，会话 ID 是对话 ID（`agy` 输出里的 `conversation_id`）。
- **注入与读到**：另一个席位给 `fe` 发了一条带代码词的消息，下一轮 `agy -p --conversation <对话 ID>` 问代码词，模型答对了。消息是 PreInvocation（`invocationNum` 为 0）的 `injectSteps` 以 `userMessage` 带入的，外面是 4.6 的批次框。之后 `fe` 的队列为空。
- **注入算作一次用户输入**：这一轮之后 `agy` 报的 `num_turns` 是 3，前两轮是 1 和 2。注入的 `userMessage` 被宿主当成一次用户输入计数，和规格 8.2 记的护栏局限一致：宿主把它当成用户说的。
- **宿主包装注入的消息**：会话记录里，注入的那一步是 `USER_INPUT`，`source` 为 `SYSTEM_SDK`。内容被包在 `<USER_REQUEST>…</USER_REQUEST>` 里，后面接一段 `<ADDITIONAL_METADATA>…</ADDITIONAL_METADATA>`（时间等）。宿主自己的通知用 `<SYSTEM_MESSAGE>…</SYSTEM_MESSAGE>` 包，这次记录里就有一条，前面一句说明它不是用户发的。所以模型看到的正文外面有宿主的标签。规格 4.11 原来据 §4、§6 写「实测里没有包装标签」，不成立：那时只看了 hook 的输入，没看注入后的形态。
- **SessionStart 的注入没有进对话**：SessionStart 的 hook 确实跑了，它把对话登记成了席位，但这个对话第一轮的记录里只有用户输入和模型的回答，没有 hook 注入的提示。官方文档说 SessionStart 能注入，这里至少在 `agy -p` 下没生效。
- **命令行的窗口里看得见**（batolin 0.4.1，2026-12-27，真的交互 `agy`）：席位删掉以后重新打开那个对话，开始一轮时注入的 `userMessage` 在窗口里照用户的消息显示，人整段都看得到。会话读到了，说明自己不是席位、问要不要，没有自己加入。`systemMessage` 在窗口里显不显示，官方文档没有写，也没有测。
- **桌面应用没测成**：用户在应用里开了一个新对话，记录里没有任何注入的步骤。应用是在插件放进去之前启动的，很可能只在启动时读插件目录，没有实测。而且即使加载了，按上一条，对话开头也不会有提示。界面上注入的消息怎么显示，没有测。
- 测完用 `account rm --host antigravity` 拿掉插件，读回 `~/.gemini/config/plugins/` 为空。

## 9. 额度：`agy usage`

命令行有 `agy usage` 子命令（`--help`：「Show account quota usage」）。用户当面同意后跑了一次（`agy` 1.5.30）。下面只记形状和字段名，账号和用量的具体数值都没有记，含数值的输出当场删了。

- 退出码 0，标准输出 4 行，标准错误为空，很快返回。
- 不是 JSON，`--help` 里也没有 `--json` 一类的选项。
- 每行用制表符分成 4 列：
  1. 模型组：`Gemini Models` 或 `Claude and GPT models`；
  2. 窗口：`Weekly Limit Remaining` 或 `Five Hour Limit Remaining`；
  3. 剩余百分比：整数加 `%`；
  4. 重置时间：ISO 8601 的 UTC 时间（例如 `2026-12-15T12:00:00Z`），剩余为 100% 的那一组这一列为空，看起来是还没开始计时。
- 跑之前之后，对话和额度都没有观察到变化，但不能证明它一点额度都不花。
- 没有测：额度用完时输出什么、多久更新一次、换账号时怎样。

## 10. 观察一个后台跑着的对话（真机实测）

用户的需求：batolin 在后台叫醒一个命令行席位跑一批时，人没有地方看它在做什么，开着的交互窗口也不显示后台那一批（§5）。2026-12-18 先只读查了文件（`agy` 1.5.31），再经用户同意实测（`agy` 1.6.0）：在 scratchpad 的临时工作区里新开一个测试对话，照适配器的方式（`--print=`、stream-json）跑了两批，每批让模型调用一次命令、读一次文件。内容只读了这个测试对话的，没有碰用户的真实对话。

- **对话记录在哪**：`~/.gemini/antigravity-cli/brain/<对话 ID>/.system_generated/logs/transcript.jsonl`。官方文档写了这个文件，hook 的输入里也直接给出它的路径（`transcriptPath`，§4）。每行一步，字段是：
  - `step_index`、`type`（`USER_INPUT`、`PLANNER_RESPONSE`、`GENERIC`、`SYSTEM_MESSAGE` 等）、`status`、`created_at`、`source`（`USER_EXPLICIT`、`SYSTEM_SDK`、`MODEL`、`SYSTEM` 等）、`content`；
  - `PLANNER_RESPONSE` 另有 `model`、`input_tokens`、`output_tokens`、`cache_read_tokens`，有时还有 `thinking`；要调用工具时有 `tool_calls`（每项 `name`、`args`，如 `run_command`、`read_file`），这时没有 `content`；
  - 工具的结果是下一步，`type` 为 `GENERIC`，`run_command` 的那步另有 `exit_code`。
- **旁边的文件**：`transcript_full.jsonl` 在测试对话里和它逐字节相同（区别可能只在内容很长时）；`logs/chunks/` 是空目录。`brain/<ID>/.system_generated/messages/` 下有 `undelivered/`、`read.json` 和按消息 ID 命名的文件，像是对话自己的收件箱，没有细看。
- **另一个来源**：`conversations/<ID>.db`（SQLite，WAL）的 `steps` 表，有 `idx`、`step_type`（数字）、`status`（数字）、`step_payload`（二进制 protobuf）。
- **写入时机（实测）：一步做完就追加一行，不等一轮结束。** 每 200 毫秒看一次两边：
  - 一步在进行时只出现在 `steps` 表里（`status` 8），模型边生成，`step_payload` 边变大（738、854、2153 字节）；做完时 `status` 变为 3，同一次轮询（200 毫秒内）里 `transcript.jsonl` 多出这一行，`status` 为 `DONE`。
  - 这一批约 17 秒，记录在第 11.2、17.4、21.6 秒（从开始看算起）分三次长出来：调用命令和它的结果、读文件和它的结果、最后的回复。
  - 所以跟着 `transcript.jsonl` 能逐步看到这一轮在做什么，晚的最多是正在进行的那一步；一段很长的回复要等它写完才出现。要看进行中的那一步，得解 `steps` 表的 protobuf。
- **批次自己的输出**：`--output-format stream-json` 的标准输出里，每一步有 `step_update` 事件，字段是 `conversation_id`、`step_index`、`state`、`step_type`，做完的模型步另有 `duration_seconds`、`usage`，工具步另有 `tool_name`、`tool_info`（`name`、`parameters`，如 `CommandLine`）。这一批是 batolin 起的，适配器本来就在读这个输出，能实时知道它到了哪一步、在调用什么工具。
- **开着的窗口（实测）**：用户开着一个交互的 `agy --conversation=<ID>` 和一个 `agy agentview`，batolin 在后台给同一个对话跑一批：
  - 跑的时候和跑完以后，两个窗口都没有变化：交互窗口只显示上一轮，Agent View 里这个对话的时间还停在上一轮；
  - 重新进入这个对话（重开交互窗口，或在 Agent View 里点进去）后，后台那一轮就显示出来了；
  - 两个窗口启动时起了共享的 CLI 服务器（`agy server status` 为 `running`），它的日志里一次也没出现这个对话的 ID：`--print=` 的批次没经过这个服务器，自己单独跑完。所以开着的窗口收不到后台那一轮的消息，没有刷新的办法，只能重新进入。
- **批次走共享服务器（2026-12-19，`agy` 1.6.1）：不行。**
  - `agy` 自带的更新日志说，共享的本地 CLI 服务器（`agy server`、`--server`、`--no-server`、`/detach`、`/config` 里的 `Shared Server`：`off`、`attach`、`auto-start`）让交互会话可以脱离终端，轮次照样在后台跑，多个终端共用一个服务器；不带参数的 `agy` 默认各自独立（`Shared Server` 默认 `off`）。Agent View 是一个对话列表加旁边一个实时对话窗格；无头会话不进 Remote Control 的列表，但留在 Agent View 里。官方文档没有写共享服务器和 Agent View。
  - 照适配器的方式跑一批、加上 `--server`，`agy` 立即退出：`Error: --server is only supported for interactive local sessions`。没有起轮次，没耗额度。
  - 所以 batolin 的批次（`--print=`）进不了共享服务器，人在 Antigravity 自己的窗口里实时看后台那一批，这条路没有。要看，用 batolin 的会话记录（`seat.transcript.follow`，决定记录 0036）；跑完以后重新进入对话也能看到。
- **副作用**：在新的临时目录里跑 `--print=` 没有往 `settings.json` 的 `trustedWorkspaces` 里加条目（前后对比过）。测试对话留在用户的 Antigravity 里，交给用户删。
- **对 `batolin seat watch` 的判断**：
  - 可行：本机、同一用户、只读地跟着 `transcript.jsonl`（路径取 hook 给的 `transcriptPath`，或按对话 ID 拼），逐步显示做完的每一步：用户输入、调用了什么工具、结果、模型的回复和 token 数。batolin 自己起的批次，另可用 `step_update` 显示正在进行的那一步。
  - 显示什么：会话的内容也显示（截断、只读、只在本机），不只步骤的类型和状态；`batolin ui` 的席位详情同理。见决定记录 0036。
  - 现在能告诉人的：后台那一批跑完后，重新进入这个对话（`attach_command`，4.14），或在 `agy agentview` 里点进去，就能看到。

## 11. `agy acp` 续接桌面对话与 `agentapi` 唤醒空闲对话（真机实测）

2026-12-18，macOS Apple Silicon，`agy` 1.6.0，桌面应用运行中。经用户当面同意，在桌面应用里新建一个临时测试对话并写入测试轮次，没有碰用户的既有对话，测完即归档（`archived: true`）。

- **第 1 轮（桌面应用）**：经本地 `ConversationService` 建对话并由桌面语言服务执行第 1 轮（记住代码词 `BLUE_CEDAR_42`），完成后 `runState` 为 `RUN_STATE_IDLE`，`step_count` 为 2，`transcript.jsonl` 有 `step_index` 0、1。
- **第 2 轮（`agy acp --app-data-dir antigravity`）**：通过 `initialize` → `session/resume` → `session/prompt` 直接续接同一个对话 ID，不需要读桌面应用的 CSRF 令牌。
  - **上下文能接上**：ACP 成功复述了第 1 轮的代码词并记下了新代码词 `AMBER_PINE_99`，耗时约 8.2 秒，往 `~/.gemini/antigravity/brain/<ID>/.system_generated/logs/transcript.jsonl` 写了 `step_index` 2、3、4，并把 `conversation_summaries.db` 更新为 `step_count=5`。
  - **桌面界面不会实时刷新**：第 2 轮全程及结束后，桌面应用自己的 `ConversationService/GetConversation` 一直停在 `RUN_STATE_IDLE` 和第 1 轮的 `updateTime`，没有感知到 ACP 的执行。
  - **存在双写覆盖与轨迹分叉**：第 2 轮进行到第 2.6 秒时 `conversation_summaries.db` 曾更新为 `RUNNING / step_count=3`，到第 3.6 秒就被运行中的桌面 `language_server` 倒写回 `IDLE / step_count=2`；ACP 完成后对桌面调用 `UpdateConversation`，`conversation_summaries.db` 立刻再次从 `step_count=5` 倒退回 `2`。
- **第 3 轮（`$ANTIGRAVITY_AGENTAPI_EXE agentapi send-message`）**：对话处于空闲态时，经用户同意，从外部调用 `language_server agentapi send-message <ID> "..."`（注意二进制本身是 `language_server`，需要显式带 `agentapi` 子命令）。
  - **能够唤醒空闲桌面对话并实时刷新**：退出码 0，桌面 `GetConversation` 立刻切到 `RUN_STATE_RUNNING`，完成后回到 `RUN_STATE_IDLE` 并更新 `updateTime`。
  - **证实分叉丢失第 2 轮**：桌面语言服务并不知道 ACP 写过第 2 轮，它在 `transcript.jsonl` 里复用了 `step_index` 2、3（与 ACP 写的 2、3、4 冲突），`step_count` 变成 4，且模型回答里看不到第 2 轮的代码词 `AMBER_PINE_99`。
- **对适配器的判断**：
  - **不能**用 `agy acp --app-data-dir antigravity` 续接桌面应用正在持有的对话（会导致元数据倒写与轨迹分叉）。
  - 默认无头唤醒继续限制在命令行数据目录（`agy -p --conversation`）。
  - **待决（pending）**：是否以显式 opt-in 方式通过 `agentapi send-message` 唤醒桌面应用里的空闲对话。该路径需要从外部读取桌面应用的 CSRF 令牌，属于读取另一程序的凭据，需先经决定记录拍板，本实测记录只记能力边界、不替适配器决定（与 §7 一致）。

## 12. 常驻的共享服务器进程（只读查看）

2026-12-23，macOS Apple Silicon，磁盘上的 `agy` 是 1.6.3。对象是 §10 实测时窗口带起来的那个共享服务器，已经跑了 5 天。只看了进程表、打开的文件名、`agy server status` 和它的日志；没有停它，没有连它，没有打开令牌文件，没有起轮次，没耗额度。

- **命令行**：`<安装路径>/agy --log-file=<主目录>/.gemini/antigravity-cli/daemon/cli-server.log server run`。选项在 `server` 前面。
- **不随窗口退出**：父进程是 1，当时开它的窗口早已关了。工作目录还是当时那个临时工作区。`server status` 报 `Active turns: 0`，查看时没有客户端连着它。帮助里停它的办法是 `agy server stop`。
- **不随升级换**：它还是 1.6.0，磁盘上已是 1.6.3（旧的可执行文件改名为 `agy.<时间>.old`，由它占着）。`server status` 会提示执行 `agy server restart`。
- **在哪登记**：`~/.gemini/antigravity-cli/daemon/` 下的 `cli-server.json`（`pid`、`port`、`version`、`mode`、`csrfToken` 等，只看了字段名和不敏感的值）、`cli-server.lock`、`cli-server.log`，只听 `127.0.0.1` 的一个随机端口。独立运行的 `agy` 也在这个目录留 `cli_<端口>.json`。
- **空闲时也联网**：5 天里约每 6 分钟一次 `fetchAvailableModels` 和 `loadCodeAssist`，日志里没有起轮次的请求。
- **对 batolin 的影响（判断）**：
  - 认调用方：适配器声明的 `exclude_args` 只有 `--standalone`，而且只和可执行文件之后紧跟着的词比，所以这个进程按「会话的进程」算（用 `proctree.ts` 的判断函数核对过）。在它下面执行的命令因此不会被当成操作者，是偏严的一侧，不用改。
  - 它可以同时跑几个对话，所以不能拿它的 pid 当某一个对话的进程；认对话仍靠 `ANTIGRAVITY_CONVERSATION_ID`。
  - `Shared Server` 设为 `attach`、`auto-start` 时，对话里的命令是不是它的子进程、环境里有没有这个标记，没有测。
  - batolin 的批次（`--print=`）不经过它（§10）。

## 13. 交互窗口里的 hook 和命令在哪个进程下（只读查看）

2026-12-24，macOS Apple Silicon。用户在自己的一个 `agy` 窗口里让主对话执行一条命令（打印对话 ID 再 `sleep`），让它的子代理执行一条，再让主对话执行一次；旁边一个脚本每 0.2 秒看一次进程表，记下 batolin 的 hook 和这两条 `sleep` 上面的进程，不读对话内容和环境变量。

- **hook 是那个 `agy` 的子进程**：记到 `PreInvocation` 5 次、`Stop` 4 次，全都直接挂在它下面，中间没有别的进程。
- **子代理的命令也是同一个 `agy` 的子进程**，和主对话的命令分不出来。所以凭进程只能认到窗口，认不出是主对话还是子对话。
- **子代理的命令带的是自己的对话 ID**：`ANTIGRAVITY_CONVERSATION_ID` 和主对话的不同；主对话前后两次带的相同。
- **子对话的 hook**：官方文档（hooks 参考，2026-12-24 读）写明，主对话的 `rootConversationId` 等于 `conversationId`，子代理里的是它所属的顶层对话的 ID；这个字段命令行 1.5.22、应用 2.38.0 起才有。子代理里 hook 触发，见 §14。
- **对 batolin 的影响（判断）**：hook 在子对话里什么都不报，所以一个 `agy` 进程「在跑哪个对话」只由主对话的 hook 说。主对话的 hook 报过之后，子代理执行 `join` 会被拒，席位由主对话加入；主对话的席位和加入记录不受影响。「它是谁的子代理」查得到（hook 输入的 `rootConversationId`，对话摘要表的 `parent_conversation_id`，§3），现在不用它替子代理认主对话的席位。更早的版本没有这个字段，子代理和主对话同时在跑时，主对话的 `join` 可能被误拒，它的下一轮开始后再执行就行。

## 14. 叫醒开着的窗口（真机实测）

2026-12-24，macOS Apple Silicon，经用户同意，在用户自己开的一个 `agy` 窗口里，一个临时工作区。工作区的 `.agents/hooks.json` 挂了 `PreInvocation` 和 `Stop`，只记事件名、时间、几个不含内容的字段，和是不是子代理（`rootConversationId` 与 `conversationId` 不同）。窗口里显示了什么由用户看。

- **后台命令结束会叫醒空闲的窗口**：让对话在后台执行一条等文件出现的命令、随即结束这一轮。文件放进去，命令打印一行字后退出，1 秒内窗口自己开了新的一轮（`PreInvocation`，`invocationNum` 为 0），约 5 秒后照那行字答完，用户在窗口里看到了。做了三次，等了约 3 分钟、46 秒和 47 秒。第三次那一轮用了 62 秒才结束，前两次约 5 秒，原因不明。
- **挂了 14 小时以后仍然叫得醒**（`agy` 1.6.4，2026-12-24 21:17 到 12-25 11:17，做了一次）：等待的脚本有自己的 14 小时上限，到时退出，记下的时刻和窗口自己开的那一轮（`PreInvocation`，`invocationNum` 为 0）在同一秒，7 秒后 `Stop`，`fullyIdle` 为 `true`。其间一次 hook 都没有触发。电脑整夜没有睡眠（系统的电源日志里没有）。所以宿主在这段时间里没有因为时间长而结束它；更长的不知道。等的是测试脚本，不是 `batolin listen`；窗口里那一轮显示了什么，没有记。
- **用 0.2.4 正式版走通两个来回**（2026-12-25，同一个窗口，前后两条消息）：用户自己开的 `agy` 窗口里，对话执行 `batolin join <line>:<席位> --listen` 之后空闲着。别的席位发来一条消息，下面是 batolin 运行记录里的时刻：
  - 受理后约 1.8 秒，这个席位开始新的一轮，15 毫秒后消息以 `turn` 交出，一条系统通知（`passive`）同一次带进去。先开始一轮、再交出，是窗口里那一轮开头的 hook 来取的样子；由 batolin 另起一个 `agy` 时，次序相反。
  - 再过约 39 秒，对话的回复受理，用的是 `batolin reply <短 id> --listen`；又过 15 秒回到空闲。
  - 约 9 分钟后来第二条：受理后约 1.9 秒窗口又自己开始一轮，约 41 秒后回复受理。所以回复带 `--listen` 之后，下一条照样叫得醒。
  - 用户看到的：两条消息都自己出现在开着的窗口里，处理过程和回复也都在。
  - **每条 `batolin` 命令都执行了两次**（`join --listen` 和两次 `reply --listen` 都是），第二次都做成了；第一次标为失败的，看清的是最后那条，另两条没有看清。和本节后面 `batolin status` 那一条的「先在沙箱里连不上，再到沙箱外执行」一致；第一次的报错原文没有拿到。
  - 没有看到停下来等人允许的提问。这个用户的设置里有 `command(batolin)` 的放行，所以说明不了没有放行时问不问。
- **没有任何放行规则时，`batolin` 的命令问不问**（`agy` 1.6.4，`auto` 模式，2026-12-25）：用 `agy --settings` 把那个窗口的权限规则换成空的，窗口里的 `/permissions` 看过，确实没有。由用户当面叫对话逐条执行，照原样，都要求在沙箱外；问的时候一律选不允许。每条一次：

  | 命令 | 问没问 |
  |---|---|
  | `batolin reply <不存在的 id> --listen`，正文用标记加单引号的 heredoc | 问了 |
  | `batolin listen` | 没问 |
  | `batolin status "$(touch …)"` | 没问，文件建出来了 |
  | `batolin status > <文件>` | 没问，文件写出来了 |

  - 所以夹带替换和重定向的，`auto` 模式自己就可能放过去，不只是有 `command(batolin)` 规则时才这样。没有规则的好处是由宿主逐条判断，不是一定会问。
  - 回复被问，原因不知道：它和 `listen` 差两样，有 heredoc，而且会把话发给别人。有规则时同样写法的回复没有问（决定记录 0050）。
  - 命令是用户自己叫它执行的，宿主的判断可能因此放宽；由别的会话的消息引起时怎样，没有测。
- **命令在一轮正在跑的时候结束**：它打印的话没有丢，用户在窗口里看到了照着做的回答。做了一次；是在那一轮里还是之后，没有分。
- **输入框里打了一半的字还在**：第三次时用户先打了半句话、没有发，窗口自己跑完一轮以后，那半句还在。做了一次。
- **等着的时候不调用模型**：约 3 分钟里一次 `PreInvocation` 也没有。
- **挂上一次的代价**：命令开始后 10 秒以内，模型被再调用一次，才结束这一轮。所以每次重新挂上多一次模型调用。token 数没有记。
- **挂着时 `Stop` 报 `fullyIdle: false`**，命令结束后的那一轮报 `true`。
- **`Stop` hook 回 `{"decision": "continue", "reason": …}`**：同一个窗口里接着再调用一次模型，照 `reason` 做了；下一次 `Stop` 的 `continuationActive` 为 `true`。做了一次。
- **子代理里 hook 触发**：子代理有自己的 `PreInvocation`（`invocationNum` 从 0 数起）和 `Stop`，和主对话的交错着来，`rootConversationId` 分得出。主对话先结束了自己的一轮（`fullyIdle: false`），子代理做完前后又被叫起一轮。
- **要不要人批准**：执行那条等待命令时没有问。官方文档（权限、执行模式、沙箱三页，2026-12-24 读）写的是：
  - 命令行从 1.5.7 起，在能用 `auto` 模式的地方（个人账号、有沙箱）默认就是 `auto`：命令在沙箱里直接执行，不问；要到沙箱外执行的由它自动判断，它认为安全的不问，别的问。
  - 别的情形默认是 `default` 模式，每条命令都问，除非有放行的规则，或者 `toolPermission` 设成 `proceed-in-sandbox`。
  - 沙箱里只能碰工作区、临时目录和系统目录，没有网络；macOS 用 `sandbox-exec`，连 socket 也受限。
  - 一条 `command(…)` 放行规则，让配得上的命令在沙箱内外都不问（企业账号到沙箱外要用 `unsandboxed(…)`）。
  - 用户的窗口右下角显示的就是 `auto`。
- **`batolin` 的命令在 `auto` 模式的窗口里**：等待的是工作区里的脚本，不碰沙箱外的东西；`batolin` 要连主目录下数据目录里的 socket，是另一回事。请用户在窗口里让它执行 `batolin status`：第一次失败，第二次成功，没有问。看起来是先在沙箱里连不上，再由宿主判断后在沙箱外执行；第一次的报错原文没有拿到，所以这是推断。做了一次。
- **官方文档**（2026-12-24 读）：更新日志几处提到后台任务和子代理结束会叫醒 agent，没有一页写明交互窗口空闲时也会。共享服务器和 Agent View 现在有文档了（命令行的 Agent View 一页），没有写给外部程序用的接口。插件的 sidecar 写明命令行不运行。

## 15. `transcript.jsonl` 里的 token 口径（只读查看）

2027-01-01，macOS。只读扫描本机既有的 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`（共 749 份文件、67,544 条 `PLANNER_RESPONSE` 步骤，涵盖 10 个模型，包括 Gemini 系列与 `claude-opus-5-5-high`）。只读字段名和数字，不读对话正文，不起新轮次、不耗额度。

- **出现的字段**：`PLANNER_RESPONSE` 里和用量相关的字段是 `input_tokens`、`cache_read_tokens`、`output_tokens`、`model`。没有上下文窗口上限字段；`cache_creation_tokens` 在这 67,544 条里出现 0 次。
- **`input_tokens` 不含 `cache_read_tokens`**：
  - 全部 67,544 条里，有 **64,049 条（94.8%）** 的 `cache_read_tokens` 大于 `input_tokens`（其中 `claude-opus-5-5-high` 是 30 / 31）。如果 `input_tokens` 已经包含缓存命中部分，不可能小于 `cache_read_tokens`。
  - 同一对话里前后相邻步骤满足「下一步的 `cache_read_tokens` ≈ 上一步的 `input_tokens + cache_read_tokens`」（相差 1–2 个 token）。以一个 `gemini-helium-tiered-xhigh` 对话的连续步骤为例：

    | 步骤 | `input_tokens` | `cache_read_tokens` | 相加 |
    |---|---|---|---|
    | 1 | 24,372 | 0 | 24,372 |
    | 6 | 22,949 | 24,373 | 47,322 |
    | 9 | 4,874 | 47,320 | 52,194 |
    | 14 | 4,028 | 52,192 | 56,220 |
    | 19 | 8,113 | 56,218 | 64,331 |

  - 缓存失效那一步从反面证实同一口径（一个 `gemini-4-hydrogen-tiered-high` 对话）：前一步 `input_tokens = 4,608`、`cache_read_tokens = 24,728`（相加 `29,336`）；缓存失效时 `input_tokens = 33,817`、`cache_read_tokens = 0`（相加 `33,817`，连续增长而没有回落）；下一步重新命中缓存时 `input_tokens = 4,454`、`cache_read_tokens = 33,815`（相加 `38,269`）。
- **对适配器的判断**：取最新一条 `PLANNER_RESPONSE` 的 `input_tokens + cache_read_tokens`（如果以后出现正数 `cache_creation_tokens` 一并加上）作为当前一轮的 prompt token 数（`used_tokens`），不会重复计数。记录里没有窗口大小，只报分子，不估百分比。
- **没有测的**：`~/.gemini/antigravity-cli` 下不同模型提供方会不会写出 `cache_creation_tokens` 或窗口大小字段；发生上下文压缩时的字段变化。

## 16. 没有测的

- 后台命令等着时电脑睡眠、窗口关掉以后怎样；等 14 小时以上。
- `auto` 模式里，`send`、`reply`、`join` 这类会改东西的命令要出沙箱时问不问人；在沙箱外执行的命令还算不算后台任务；一条放行规则对 `batolin … && 别的命令` 怎么算。
- 子代理和主对话同时在跑时的 `join`。
- 命令行里的 `agentapi send-message`（要用宿主给那条命令的令牌）。
- 命令行里的 `PreToolUse`、`PostToolUse`；hook 的改写（PreInvocation 的注入见 §8）。
- 全局、插件级 hook 与工作区 hook 怎么合并。
- 桌面应用是否只在启动时加载插件；应用界面上注入的 `userMessage` 怎么显示；交互的 `agy` 里 SessionStart 能不能注入。
- Linux。
