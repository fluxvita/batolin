# ACP（Agent Client Protocol）调研

> 状态：调研材料，只调研事实，不做设计。用于 0.3.0 的宿主适配（[#24](https://github.com/fluxvita/batolin/issues/24)）。
>
> 读取日期：2026-12-12。核对方式：经网页抓取读取，抓取工具会转述页面内容，所以除了标明「原文」的几处，措辞都不是逐字的。「未验证」= 在一手来源里没找到，或只见于第三方页面。
>
> 这里的 ACP 是 Zed 发起的 Agent Client Protocol（agentclientprotocol.com），不是 IBM 的 Agent Communication Protocol（后者已并入 A2A，见 `prior-art-protocols.md` §1.3）。

## 结论

- ACP 是「客户端（编辑器）起一个 Agent 子进程，经 stdin/stdout 用 JSON-RPC 驱动它」的协议。一轮的结束是显式的：`session/prompt` 的回复带 `stopReason`。权限请求由 Agent 发给客户端，由客户端回答。
- 对 batolin 来说，它只能驱动 **batolin 自己起、自己持有** 的 Agent 进程，认领不了人在宿主自己的界面里打开的会话。所以它适合「有消息才启动」的席位和模板（没人看着的会话），替代不了按宿主写的、认领人打开的会话的适配器。
- 支持面很广：官方列表里有 56 个 Agent。与 batolin 第一版宿主相关的几个：
  - Antigravity CLI 原生支持（`agy acp`）；
  - Codex 和 Claude 经适配层支持（`codex-acp` 包着 Codex App Server，`claude-agent-acp` 包着 Claude Agent SDK，都不是它们的交互界面）；
  - Gemini CLI 原生支持，但官方横幅说它已被 Antigravity CLI 取代；
  - dsh 不在官方列表里，但包里自带 ACP（`dsh --profile acp`，见 `dsh.md`）。

## 1. 传输与版本

- JSON-RPC 2.0，有请求和单向通知。Agent 通常作为客户端的子进程运行，由客户端启动。来源：https://agentclientprotocol.com/protocol/overview
- 正式定义的传输只有 stdio：每行一个 JSON，Agent 的 stdout 只放 ACP 消息，日志走 stderr。允许自定义传输，只要保持 JSON-RPC 格式和生命周期；可流式的 HTTP 传输还在 RFD 阶段，WebSocket 没有定义（未验证）。来源：https://agentclientprotocol.com/protocol/transports
- 版本：`initialize` 里的 `protocolVersion` 是一个整数主版本（现为 1）。客户端报自己支持的最新版本，Agent 支持就照回，不支持就回自己的最新版本，客户端不支持就断开。来源：https://agentclientprotocol.com/protocol/initialization

## 2. 生命周期

- `initialize` 协商能力：
  - 客户端一侧有 `fs.readTextFile`、`fs.writeTextFile`、`terminal` 等；
  - Agent 一侧有 `loadSession`、`promptCapabilities`、`mcpCapabilities`、`sessionCapabilities`（`list`、`resume`、`close`、`delete` 等）；
  - 没有声明的能力按不支持处理。

  来源：同上。
- `session/new`：参数 `cwd`（绝对路径）、`mcpServers`，回一个 `sessionId`。来源：https://agentclientprotocol.com/protocol/session-setup
- `session/load`：可选，只有 Agent 声明了 `loadSession` 才能调；Agent 要先经 `session/update` 把完整历史重放一遍，然后才回复。`session/resume`（不重放）、`session/close`、`session/list` 同样按能力声明。来源：同上，及 overview。
- `session/prompt`：参数 `sessionId`、`prompt`（内容块数组）。这一轮以回复结束，回复带 `stopReason`。下面是原文的意思：
  - `end_turn`：模型答完，没有再要工具；
  - `max_tokens`：到了 token 上限；
  - `max_turn_requests`：一轮里的模型请求次数到了上限；
  - `refusal`：Agent 拒绝继续；
  - `cancelled`：客户端取消了这一轮。

  来源：https://agentclientprotocol.com/protocol/prompt-turn
- 一轮还没结束时能不能再发 `session/prompt`：页面只说「一轮结束之后，客户端可以再发」（原文 "Once a prompt turn completes, the Client may send another `session/prompt`"），没有允许、也没有禁止并发（未验证）。
- `session/cancel` 是通知，只带 `sessionId`。客户端必须对还挂着的权限请求回 `cancelled`。Agent 停掉模型请求和工具调用，把剩下的更新发完，然后对原来的 `session/prompt` 回 `cancelled`。来源：同上（原文）。
- 模式：`session/new` 可以回 `modes`，客户端用 `session/set_mode` 切换。页面说以后会换成 Session Config Options。来源：https://agentclientprotocol.com/protocol/session-modes

## 3. Agent 发来的更新

`session/update` 的种类：`user_message_chunk`、`agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`、`plan`、`available_commands_update`、`current_mode_update`、`config_option_update`、`session_info_update`、`usage_update`。另有几种要客户端声明了能力才发，例如子 Agent、压缩上下文。来源：prompt-turn。

## 4. 权限

- `session/request_permission`：Agent 可以发、也可以不发，由 Agent 决定。参数：
  - `sessionId`；
  - `toolCall`：要做的工具调用；
  - `options[]`：每项有 `optionId`、`name` 和 `kind`，`kind` 取 `allow_once`、`allow_always`、`reject_once`、`reject_always`。

  回复是选中的一项 `{outcome: "selected", optionId}` 或 `{outcome: "cancelled"}`。`allow_always`、`reject_always` 由 Agent 自己记住。来源：https://agentclientprotocol.com/protocol/tool-calls
- 客户端可以按自己的设置自动允许或拒绝。Agent 不能把不认识的结果当成同意。拒绝之后 Agent 怎么做，页面没写（未验证）。
- 工具调用的字段各自是什么（tool-calls 页，原文）：
  - `title` 是 "A human-readable title describing what the tool is doing"；
  - `kind` 是展示用的："Tool kinds help Clients choose appropriate icons and optimize how they display tool execution progress." 取值有 `read`、`edit`、`delete`、`move`、`search`、`execute`、`think`、`fetch`、`switch_mode`、`other`（默认）；
  - `locations`："Locations are display metadata and do not grant file access."（「Following the Agent」一节）；
  - `rawInput`："The raw input sent to the tool." 任何 JSON 值都可以；
  - `name`（可选）："Names are opaque, informational metadata and do not advertise a capability or grant authorization."
- 权限选项（「Permission options」一节，原文）："`kind` is only a UI hint."；"The option `name` describes the scope."；"The Agent owns remembered decisions."
- 安全（「Security」一节，原文）："Automatic approval **SHOULD NOT** rely only on `title` or option `name`."；"Agents **SHOULD NOT** treat an outcome they don't recognize as approval."
- 文件系统页的「Security」一节（https://agentclientprotocol.com/protocol/file-system ，原文）：客户端声明了文件能力时，"The Client performs these operations itself, so it is responsible for checking them."；"A permission request from the Agent does not replace the Client's own checks."；客户端在 `fs/write_text_file` 改动控制执行或批准的文件之前应当问人，"such as version-control hooks, editor or Agent settings, and MCP configuration."
- 不发权限请求的运行方式由各 Agent 自己提供，例如 `codex-acp` 的 `INITIAL_AGENT_MODE=agent-full-access`（https://github.com/agentclientprotocol/codex-acp）。

## 5. 客户端一侧的方法

`fs/read_text_file`、`fs/write_text_file`、`terminal/*`（`create`、`output`、`release`、`wait_for_exit`、`kill`）、`elicitation/create`，都要客户端声明了能力才会被调；客户端可以不提供，这时 Agent 用自己的文件和终端。来源：initialization、overview。

## 6. 各宿主的支持

官方列表：https://agentclientprotocol.com/overview/agents（读取时 56 个）。

| 宿主 | 方式 | 备注 | 来源 |
|---|---|---|---|
| Antigravity CLI | 原生，`agy acp`，stdio | 原文：编辑器把 `agy acp` 当子进程启动，经 stdin、stdout 用 JSON-RPC 通信；Agent、工具、登录和设置都来自 Antigravity CLI；登录先用交互式 `agy` 登一次，或 `agy acp --login`。会话的新建、载入、恢复和权限请求这一页没写，完整说明在 `/docs/ide/extensions/acp`（未读）。ACP 里的会话会不会出现在 Antigravity 自己的界面里，没写（未验证）。论坛上有人问第三方编排工具接入是否合乎服务条款 | https://antigravity.google/docs/cli/acp.md |
| Gemini CLI | 原生，`gemini --acp` | 支持新建、载入、prompt、取消、切模式。官方横幅说 2026-06-18 起被 Antigravity CLI 取代 | https://geminicli.com/docs/cli/acp-mode/ |
| Claude | 适配层 `claude-agent-acp`（npm `@agentclientprotocol/claude-agent-acp`） | 包的是 Claude Agent SDK，不是 Claude Code 的交互界面；支持经 `session/load` 重放、`session/resume`。会话是否出现在 Claude Code 的交互界面里，未验证 | https://github.com/zed-industries/claude-agent-acp |
| Codex | 适配层 `codex-acp` | 起 Codex App Server 再翻译成 ACP；支持 `session/load` 重放、fork | https://github.com/agentclientprotocol/codex-acp |
| Goose | 原生，`goose acp`（stdio）；`goose serve` 经 HTTP、WebSocket 提供 ACP | 官方文档页读取时 404，以上只见于第三方镜像（未验证） | https://goose-docs.ai/docs/guides/acp-clients |
| dsh | 原生，`dsh --profile acp`（`dsh acp`），stdio；不在官方列表 | 包源码里核对过（`dsh.md` §1）：有新建、列出、恢复、关闭、prompt、取消，没有 `session/load`；一轮出错也回 `end_turn`；权限只有允许一次、拒绝一次；会话和别的 profile 存在同一处 | `dsh.md` |
| 其他 | 原生 | GitHub Copilot CLI、OpenCode、Kimi、Kiro、Junie、Qoder、Mistral、Grok、OpenHands、Augment 等；Pi 经适配层 | 官方列表 |

## 7. 多会话与持久化

- 一个 Agent 进程可以跑几个独立的会话，各有自己的上下文、历史和状态。Agent 重启之后，以及换一个客户端，都能接着用原来的会话，但前提是 Agent 声明了 `loadSession`。来源：session-setup。
- 一个进程里的几个会话能不能同时各跑一轮，看各家实现（未验证）。

## 对 batolin 适配器能力声明的对应（推断，待实测）

- `push`：`session/prompt` 只能在一轮结束后发，对应 `turn`（下一轮开始）。没有「插进正在跑的一轮」的方法，所以没有 `now`，除非某个 Agent 另有扩展。
- `take: passive`：不适用，ACP 里的会话没有人打开它的 hook。
- 确认：`session/prompt` 的回复就是这一轮结束的回执，`stopReason` 说明怎么结束的，所以给得出确认（`confirms: true`）。
- 状态：在 `session/prompt` 等回复期间是 `working`，回复之后是 `idle`。权限请求挂着时，相当于 4.11 的 `blocked`，但没有人会来回答，要由持有进程的 batolin 按策略回答（#24 的第二个冲突）。
