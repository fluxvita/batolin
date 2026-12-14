# Antigravity 实测记录

> 状态：实测记录（#110），做于 2026-12-14，macOS（Apple Silicon）。桌面应用 Antigravity 2.40.0，命令行 `agy` 1.5.30。官方文档读取于同一天。只测了一次，换版本可能变。凭据类文件只记位置，没有打开、复制或修改；没有改用户的 Antigravity 设置和全局配置，hook 只放在临时工作区里，试完删除。

## 结论

- **两种入口，两份数据。** 桌面应用（「AGY Hub」）和命令行 `agy` 是两个程序：应用的数据在 `~/.gemini/antigravity`，命令行的在 `~/.gemini/antigravity-cli`，两者共用 `~/.gemini/config`（插件、skill、全局 hook）和系统钥匙串里的登录凭据（`agy` 装好就是已登录状态）。
- **会话以对话 ID（UUID）区分**，存在 `<数据目录>/brain/<对话 ID>/`、`conversations/` 等处。
- **有 hook，形状和 Claude Code 的接近**（[官方文档](https://antigravity.google/docs/hooks.md)）：事件 `SessionStart`、`PreToolUse`、`PostToolUse`、`PreInvocation`、`PostInvocation`、`Stop`，stdin 进 JSON、stdout 出 JSON。`SessionStart`、`PreInvocation`、`PostInvocation` 能往对话里注入系统消息或用户消息（`injectSteps`），`Stop` 能让 agent 在同一轮里接着做（`decision: "continue"`）。实测：命令行 `-p` 下这些 hook 都触发，hook 进程的环境里有 `ANTIGRAVITY_CONVERSATION_ID`。
- **无头和续接只有命令行有。** `agy -p` 跑一轮就退出，`--output-format json` 给出对话 ID、状态和回复；`--conversation <ID>` 续接同一个对话；`--input-format stream-json` 在一个进程里跑多轮，每轮的开始和结束都有事件。
- **给运行中的对话送消息**：应用自带 `agentapi`（`language_server agentapi`），有 `new-conversation`、`send-message`、`get-conversation-metadata`。它要 `ANTIGRAVITY_LS_ADDRESS` 和 `ANTIGRAVITY_CSRF_TOKEN`：在对话里跑的命令环境里有；从外部用，就要读中枢记在 `~/.gemini/antigravity/daemon/hub_<pid>.json` 里的令牌。见 §7。

## 1. 依据

- 官方文档：<https://antigravity.google/docs/hooks.md>、<https://antigravity.google/docs/cli/headless.md>，以及安装脚本 <https://antigravity.google/cli/install.sh>。
- 本机安装的程序：应用包里的文件名、命令行入口的 `--help`、二进制里出现的环境变量名（只看名字）。
- 实测：§4、§5。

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
- **命令行**（`~/.gemini/antigravity-cli`）：`brain/<ID>/`、`conversations/`、`conversation_summaries.db`、`cli.log` 等。hook 的输入里 `transcriptPath` 指向 `<数据目录>/brain/<ID>/.system_generated/logs/transcript.jsonl`（官方文档）。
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
- 提示词都不调用工具，所以 `PreToolUse`、`PostToolUse` 没有触发，没测。

## 5. 无头与续接（命令行实测）

- `agy -p "<提示>" --output-format json`：一行 JSON，含 `conversation_id`、`status`（`SUCCESS`）、`response`、`num_turns`、`duration_seconds`、`usage`，退出码 0。
- `--conversation <ID>`：续接同一个对话，`conversation_id` 不变，`num_turns` 累计到 2。
- `--input-format stream-json --output-format stream-json`：stdin 每行一个 `{"event":"user","message":{"content":"…"}}`，同一个进程跑了 2 轮。输出先是 `init`（含 `conversation_id`、`cwd`、`permission_mode`、`tools`），然后是 `step_update`：每轮一个 `user_input`（DONE），再一个 `agent_response`（ACTIVE，然后 DONE），每轮结束一个 `result`。关掉 stdin 进程就退出。
- 权限：无头时没法问人，按设置里的模式决定，批不了的工具调用被拒（运行继续，stderr 上说明）。本次的提示词不调用工具，没碰到。

## 6. 桌面应用（待补）

在一个临时工作区里，由用户在应用界面上开一个对话：第 1 轮让 agent 打印对话里命令拿到的 `ANTIGRAVITY_` 变量名，第 2 轮让 agent 在对话内部用 `agentapi send-message` 给自己的对话发一条消息，看能不能这样送进消息、送进去后会不会开新的一轮。结果待补。

## 7. 对适配器的含义（判断）

- **发现**：按数据目录下 `brain/`、`conversations/` 的 UUID 找对话；应用和命令行要分别看两个数据目录。正在跑的对话可以从 `presence/<ID>.lock`（应用）判断，待核实。
- **一轮的开始和结束**：hook 足够。`PreInvocation` 在每次模型调用前触发，不是每轮一次，判断「一轮开始」要用 `invocationNum` 为 0 那一次；`Stop` 是一轮结束。命令行的 `stream-json` 输出另有每轮的开始和结束事件。
- **送消息**：
  - 一轮开始时送：`PreInvocation`（`invocationNum` 为 0 时）返回 `injectSteps` 带上消息，和 Claude Code 适配器的 hook 做法对应。
  - 空闲时送、把对话唤醒：命令行能用 `agy -p "<消息>" --conversation <ID>` 开新的一轮（无头，每次一个进程）；桌面应用里正在开着的对话，只有 `agentapi send-message` 这条路（§6 待实测）。
  - `agentapi` 从外部用，要读中枢的 CSRF 令牌，等于适配器读宿主的凭据。取舍：能唤醒应用里的对话、和应用的界面一致；代价是读宿主凭据，令牌的存放方式不在公开文档里、随时可能变。是否这样做属于适配器设计，本记录不替它决定。
- **会话身份**：hook 和对话里的命令都有 `ANTIGRAVITY_CONVERSATION_ID`，相当于 Claude Code 的会话变量，可以用来认出调用方是哪个对话。
- **账号**：只有一个登录，没有按目录分账号，所以「一个账号一个配置目录」的模型对它不成立，适配器声明要另想。

## 8. 没有测的

- `PreToolUse`、`PostToolUse`（提示词没调用工具），以及 hook 的阻止、改写、注入是否真的生效（只记了字段名，没返回内容）。
- 桌面应用里的 hook 和 `agentapi`（§6）。
- 对话进行中从外部送消息会怎样排队。
- 全局、插件级 hook 与工作区 hook 怎么合并。
- Linux。
