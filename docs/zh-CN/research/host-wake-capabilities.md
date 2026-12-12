# 各宿主的「外部唤醒」能力调研

> 状态：调研材料，结论处已注明哪些经过原文核对。
>
> 写于 2026-11-28，那时项目还叫 baton，规格还没有写。Claude Code 之后的实测见 `claude-code-probes.md`，两者不一致时以它为准。文中「作者本机观察」的记录属于 batolin 的前身 agentline，没有公开，读者无法核对，按待核实看。
>
> 读取日期：2026-11-28（所有来源均在这一天读取）。范围：只调研事实，不做设计。

## 核对方式说明（先读这个）

每节标题后标注核对方式：

- **[包内源码，作者直接读]**：dsh，直接读已安装的包，另引作者本机观察（记录未公开）；行号为读取时的行号。
- **[官方原文，经检索读取]**：用 `gh api` / `curl` / 网页抓取读官方文档或仓库源码，未逐条复核。来源 URL 与行号照读取时的记录转录；行号取自读取时的 main/dev 分支，会漂移，用之前请按路径重读。
- 「未验证」= 在一手来源里没找到，没有用记忆补；「推断」= 由官方示例或类型注释推出，来源没有逐字说。
- 缩写：`$H` = `@deepseek-ai/dsh@0.2.2-rc.1` 包内的 `node_modules/@deepseek-ai` 目录。

## 结论

十三个对象里，**没有哪一个是「所有宿主都能同一种方式被唤醒」**，但能唤醒空闲会话的占多数：

1. **有宿主原生对外入口（外部进程直接连宿主，不用在宿主里写代码）**：OpenCode V2（HTTP）、OpenClaw（`system event` / `chat.send`）、OpenHands agent-server（REST/WebSocket）、Hermes（本机 control socket + WebSocket）、Cline（hub WebSocket，仅限经 hub 的会话）、Goose（`goose serve` 的 ACP）、Codex（`codex queue`，实验性）、Claude Code（跨会话消息的 inbox socket，以及实验性的 channels）。
2. **要在宿主里装插件/扩展，由它自带监听再调宿主 API**：dsh（`steer`，作者本机观察，记录未公开）、Pi（`pi.sendMessage(..., {triggerTurn:true})`，官方有文件触发示例）、Claude Code 的 `asyncRewake` hook（作者本机观察，记录未公开；前身 agentline 的适配器用的就是它，见 `claude-code-probes.md` 开头）、Hermes 的 `ctx.inject_message`、Cline 插件的 `emitEvent("steer_message")`。
3. **只能在轮边界查收**：Gemini CLI（没找到任何外部入口；`BeforeAgent` / `AfterAgent` hook 只在已有一轮时生效）。Codex 与 Goose 的 hook 也只能在轮末续一轮，不能唤醒空闲会话。
4. **只能靠模型主动查（MCP 工具）**：所有宿主都可作为兜底，但官方文档明说是「模型去查，没有推送」。
5. **SDK**：Claude Agent SDK 自己持有会话，流式输入就是推送接口，但不能注入别人开着的交互会话；OpenAI Agents SDK 没有内置机制，要应用层自建循环。

几个对设计影响最大的事实：

- **「已进入会话」的确认强弱差别很大**：Claude Code channels 明确不确认（静默丢弃）；Pi 的 `sendMessage` 返回 `void`；OpenCode V2 / Goose / OpenClaw / Cline / OpenHands 有带 id 的回执，其中 OpenCode V2 支持幂等重发；dsh 要靠 `sessions.flush` 才算落盘。
- **来源标记不是各家都有**：OpenCode V2 与 Pi 文档明说模型看不到来源标签，来源得写进正文；Claude Code 有 `<channel source=...>` 包装与跨会话的「不是用户」说明；dsh 有 `source.kind` 且校验严格。
- **OpenCode 的 V1/V2 server API 不兼容**，常见资料里的 `prompt_async`、`/tui/*` 是 V1；现行 V2 是 `/api/session/:id/prompt|synthetic`。
- **Codex 的 hook 后台输出不会唤醒空闲会话**（与 Claude Code `asyncRewake` 相反）；`codex mcp-server` 已移除。
- **Goose 旧的 goosed HTTP 路由已不在源码里**，现为 `goose serve`（ACP over HTTP/WebSocket）。

## 总表

格内一句话；「未验」= 未验证。「轮中」指会话正在运行一轮。

| 宿主 | 1 空闲会话能否被外部唤醒、机制 | 2 轮中插入、边界 | 3 模型看到的角色/包装 | 4 进入会话的确认 | 5 做不到时的退化办法 | 6 无人值守启动 | 7 扩展可得标识 |
|---|---|---|---|---|---|---|---|
| Claude Code | 能：跨会话 inbox socket（v2.1.224+，空闲时开新轮）；channels（MCP 通知，实验，`-p`/SDK 下被忽略）；会话内 `asyncRewake` hook 退出码 2（作者本机观察，记录未公开） | 跨会话消息在工具调用之间读取；channels 文档只写「下一轮合并交付」（轮中是否插入未验）；asyncRewake 轮中边界未验 | channels 为 `<channel source=...>` 包装（role 未明说，推断为带来源的 user）；跨会话为纯文本并声明「非用户」；asyncRewake 为 system reminder | channels 明确不确认；跨会话发送端有 Not sent/Delivered 文本，socket 帧确认未验；hook 无 | 会话内 hook 轮询、`Stop` 退出码 2 续轮、MCP 工具让模型查 | `claude -p`、`--resume`、`--session-id`、`--permission-mode`；无 `--cwd`，靠进程 cwd；`--bg` | hook 输入 `session_id`、`transcript_path`、`cwd`；环境变量 `CLAUDE_CODE_SESSION_ID`；父会话字段未验 |
| Codex CLI | 能（实验）：`codex queue --thread` 经 `thread/queue/add`，线程空闲即起新轮；纯本地无 daemon 的 TUI 能否被唤醒未验；hook 后台输出不唤醒 | `turn/steer` 追加到进行中的轮（边界未验）；`queue` 在轮结束、线程空闲后分发 | `UserInput` 即用户消息，有无来源标签未验；`thread/inject_items` 可注入原始 item 且不起轮 | JSON-RPC 有响应（`{turnId}` / queuedSubmission id），仅表示入队 | `Stop` hook `decision:"block"` 续一轮（只在轮末）；`notify` 是出站 | `codex exec`、`exec resume <id>`、`-C`、`--sandbox`、`--json` | hook 输入 `session_id`、`cwd`、`turn_id`；app-server 有 `thread.sessionId` / `forkedFromId`；hook 环境变量未验 |
| dsh | 能：插件调 `agent.steer(msg)`，空闲时开新一轮（包内源码；作者本机观察，记录未公开）；web profile 的会话控制器也有按 `steer`/`followup` 的 prompt 接口（鉴权未读，未验） | `steer` 在下一个 step 边界消费；`followup` 排到下一轮 | 用户消息，带 `source: {kind:"plugin:<name>", form:"relay"}`，宿主校验器检查来源 | 无同步确认；落盘靠 `ctx.sessions.flush`，flush 成功才算进入 | 不需要（`inject` 不唤醒，`followup` 排下一轮） | `dsh headless`：`--session-id`、`--permission-mode`、`--approval-policy`、`--add-dir`；cwd 取进程目录，恢复时须与会话记录一致 | `Session`、`SessionId`、header 的 `cwd`、`origin`（来自本机源码与笔记；插件侧字段引自早先的 dsh 实测笔记，未复核） |
| Gemini CLI | 没找到外部入口（hooks、MCP 通知、IDE companion、ACP 均不是）；结论是检索所得，非官方明说 | 只有 TUI 内用户输入的 model steering（实验，下一轮开始时交付），外部不能触发 | steering 为带固定指令的 hint 文本；注入后的 role 未验；hook `additionalContext` 有固定说法 | 外部通道不存在；steering 有小模型生成的确认语 | `BeforeAgent`/`AfterTool` hook 轮询并注入；`AfterAgent` 返回 `deny`+`reason` 续轮；MCP `poll` 工具；或另起 `gemini -r <id> -p` | `-p`、`--output-format`、`-r <id> "query"`、`--approval-mode`；无 cwd flag（未验） | hook 输入 `session_id`、`transcript_path`、`cwd`；父会话未验 |
| OpenCode | 能（V2，v2.x）：`POST /api/session/:id/prompt` 或 `/synthetic`，空闲时 wake；V1 的 `/tui/*`、`prompt_async` 在 V2 已不见 | `delivery: steer`（下个安全步骤边界，默认）或 `queue`（本轮结束后逐条） | `role:"user"`，正文原样，无来源标签；`metadata` 模型不可见 | 有：返回入队项与 id，自带 id 可幂等重发 | 不需要 | `opencode run`：`--session`、`--continue`、`--auto`；无 `--dir`；或 HTTP 建会话带 `location`、`permissions` | `ctx.location`、`sessionID`；`create` 支持 `parentID`，`get` 返回体字段未验 |
| Pi | 能：扩展里监听文件/socket，调 `pi.sendMessage(..., {triggerTurn:true})`；Pi 自身不开外部入口 | `deliverAs`：`steer`（本轮工具执行完、下次模型调用前）、`followUp`（无工具调用时）、`nextTurn` | `sendMessage` 为 custom 消息，送模型前转成 user，无包装；`sendUserMessage` 是真 user 消息 | 弱：两个 API 返回 `void`；RPC 的 `prompt` 命令有 `disposition` | 不需要 | `pi -p`、`--mode rpc`、`--session`、`--continue`；无审批，无权限模式；无 `--cwd` | `ctx.cwd`、`getSessionId()`、`parentSession`（新建会话时） |
| Goose | 能但限 `goose serve` 里的会话：ACP `session/prompt`；交互式 `goose session` 能否被外部推未验 | `_goose/unstable/session/steer`，并入下一次模型请求（出队点位未验）；run 结束时未取走的 steer 丢弃 | user 消息，`metadata.steer=true`；其余包装未验 | 有：`SteerSessionResponse{run_id,message_id}`、`queuedSteer` 通知 | batolin 自起 `goose serve` 驱动；`Stop` hook 只能在轮末续轮 | `goose run -t/-i/--recipe`、`-r`、`GOOSE_MODE`；无 `--cwd`（未验） | MCP 请求 `_meta` 有 `agent-session-id`、`agent-working-dir`；hook 有 `session_id`、`working_dir`；无父会话 |
| Cline | 能但限经 hub 的会话：hub WebSocket `run.start`/`run.enqueue`；VS Code 扩展走进程内，未发现外部入口 | `delivery: steer`（中止当前生成，下一次请求边界并入）或 `queue`（本轮后） | user 消息；`formatModePrompt` 的包装未验 | 有：`run.enqueue` 回复 `{runId,acceptedAt,queuePosition}`，另有 `pending_prompt_submitted` 事件 | VS Code 无外部入口：另起 hub/CLI 会话；hook 不能唤醒空闲会话 | `cline "prompt"`（默认 yolo）、`--id`、`-c/--cwd`、`-z`（后台 hub） | hook 载荷 `taskId`、`workspaceRoots`、`parent_agent_id`；插件 `ctx.cwd`、`ctx.session.sessionId` |
| OpenHands | 能：agent-server `POST /api/conversations/{id}/events`（`run:true`）或 WebSocket `/sockets/events/{id}` | 追加事件，下一次迭代处理；等待确认时会拒绝挂起动作 | `Message(role="user")`；带 `sender_conversation_id` 时加「非用户」前缀 | REST 只返回 `Success()`；事件流可回放确认 | 不需要 | `POST /api/conversations`（`workspace`、`initial_message`、`confirmation_policy`）、用已有 id 恢复；CLI `--headless`、`--resume` | `conversation_id`、`parent_conversation_id`；hook 有 `session_id`、`working_dir` |
| Hermes Agent | 能：插件 `ctx.inject_message`（需 `allow_gateway_injection`）；外部进程走本机 control socket 换 ticket 再连 WebSocket `prompt.submit`；HTTP API server 不行 | 注入排队等下一轮；WebSocket `session.steer`/`redirect` 可轮中；消息平台有 busy 模式 | `role="user"` 即普通输入，其他角色加 `[role]` 前缀 | `inject_message` 返回 bool 仅表示已接受异步派发；`prompt.submit` 为持久准入 | 不需要 | `hermes chat -q --oneshot`、`--resume`、`--in <dir>`、`--yolo`；`cron` | hook 有 `session_id`、`parent_session_id`；`ctx.session_cwd()`；`session_key` 与 CLI session id 不同 |
| OpenClaw | 能：`openclaw system event --mode now --session-key`；Gateway RPC `chat.send`；HTTP 带 `x-openclaw-session-key`；插件 `enqueueNextTurnInjection` | 队列模式 `steer`（默认）/`followup`/`collect`/`interrupt`；steer 追加在工具结果之后、下一次 LLM 调用前 | system event 为带时间戳的 `System:` 行（落在 user 还是 system 未验）；`chat.send` 为 user 消息 | `system event` 仅表示 Gateway 接受；`chat.send` 的 `messageSeq` 才是已提交回执 | 不需要 | `openclaw agent exec`（`--cwd`、`--json`）；`openclaw agent --session-id`；权限模式开关未验 | `sessionKey`、`runId`、`agentId`（hook 里可能缺）；`parentSessionKey`；hook 读 cwd 未验 |
| Claude Agent SDK | 对自己持有的会话能：流式输入 / `streamInput`，空闲开新轮；别人开着的交互会话无入口（未验证存在） | `priority`：`next`（下个工具结果边界）、`later`（轮末）、`now`（后台化或中断） | `role:"user"` 的 `SDKUserMessage`，`origin` 标来源；模型侧可见包装未验 | 间接：`SDKUserMessageReplay`、`interrupt()` 回执；入队语义未验 | 回到 Claude Code 的 channels/inbox socket | `query({prompt,options})`：`cwd`、`resume`、`sessionId`、`permissionMode` | 消息含 `session_id`；init 含 `cwd`；父会话未验 |
| OpenAI Agents SDK | 无内置机制（没找到，非证明不存在）；应用层自建循环再调 `Runner.run(..., session=)` | 运行中无入队接口；只能 `cancel(mode="after_turn")` 后 `RunState.add_input()` | `add_input` 字符串为 user message；库不加包装 | `pending_input`、`new_items`，只保证 SDK 记录，不保证提供方送达 | 应用层队列 + `RunState` 序列化跨进程恢复 | 库：`Runner.run` 传输入或 `RunState`；cwd/权限模式无通用概念 | `Session.session_id`、`conversation_id`；hook 上下文里没有，须自己放进 `context` |

## 按唤醒能力分级

「空闲会话」指宿主进程活着、会话已加载、等待输入。

### 一级：能唤醒空闲会话

**1a 宿主原生对外入口**（外部进程直接连宿主，不需在宿主里写代码；注意各自限定）：

- OpenCode V2：HTTP，默认一个共享后台 server，TUI 与外部进程是它的两个客户端（TUI 是否实时渲染外部投递：未验证）。
- OpenClaw：CLI、Gateway RPC、HTTP 三条。
- OpenHands agent-server：REST 与 WebSocket。
- Hermes：control socket + WebSocket（要自己处理 ticket 与 `execution_generation`）。
- Cline：hub WebSocket，**仅限经 hub 的会话**；`backendMode: "auto"` 回退到进程内时进不去；VS Code 扩展未发现入口。
- Goose：`goose serve` 的 ACP，**仅限 server 里的会话**；交互式 `goose session` 进程未验证。
- Codex：`codex queue`，**实验性**；无 daemon 的纯本地 TUI 能否被唤醒未验证。0.177.3 的源码细节见 `codex-probes.md`。
- Claude Code：跨会话 inbox socket（线上消息格式文档未给出，未验证）；channels（research preview，限制多）。

**1b 要在宿主里装插件/扩展，由它自带监听**：

- dsh：插件 `agent.steer`（作者本机观察，记录未公开）。
- Pi：扩展 + `pi.sendMessage(..., {triggerTurn:true})`，官方示例 `file-trigger.ts`。
- Claude Code：`asyncRewake` hook（作者本机观察，记录未公开；前身 agentline 的适配器用的就是它，见 `claude-code-probes.md` 开头）。
- Hermes：插件 `ctx.inject_message`。
- Cline：插件 `ctx.emitEvent("steer_message", ...)`（hook 3 秒超时）。

**SDK**：Claude Agent SDK 对自己持有的会话能（不是向别人的交互会话注入）。

### 二级：只能在轮边界查收

- Gemini CLI：`BeforeAgent` / `AfterTool` 轮询注入，或 `AfterAgent` 返回 `deny` 续一轮；都需要先有一轮在跑。要真正「空闲唤醒」只能另起进程（`gemini -r <id> -p`，是新进程不是注入）。
- Codex（仅 hook 路径）：`Stop` hook 续轮；后台 hook 明确不唤醒。
- Goose（仅 hook 路径）：`Stop` hook 可阻断续轮，有上限（默认 8），其余 hook 只观察。

### 三级：只能靠模型主动查

- 没有宿主**只有**这一级；它是所有宿主的兜底：给模型一个 MCP `poll` 工具。Claude Code 文档原话是「Standard MCP server: Claude queries it during a task; nothing is pushed」。
- OpenAI Agents SDK 不属于这三级：它是库，唤醒由应用层循环负责。

## 各宿主细节与来源

> 下列来源的读取日期均为 2026-11-28；除 dsh 外经检索读取，未逐条复核。

### Claude Code [官方原文，经检索读取]

1. 外部推入空闲会话：
   - 跨会话消息：「When the receiving session is idle, Claude Code starts a new turn with the message.」每个会话绑定一个 Unix socket（Windows 命名管道），路径在 `/status` 的 `Peer address` 与环境变量 `CLAUDE_CODE_MESSAGING_SOCKET`，token 在 `CLAUDE_CODE_MESSAGING_TOKEN`；macOS/Linux v2.1.224+。`claude -p` 会话也绑（`--bare` 不绑）。接收方 `crossSessionInbound`（accept/hold/refuse）；默认按双方权限模式分类，接收方在 bypass 模式时来自非 bypass 方的消息被 hold，`-p` 下按 `dialogExpiry`（默认 5 分钟）过期丢弃，无人值守须设 `accept`。线上消息格式除首行 `{"type":"auth","token":...}` 外文档未给 → 未验证。
   - channels：MCP server 声明 `capabilities.experimental['claude/channel']`，发 `notifications/claude/channel`；须 `--channels`；research preview；需 claude.ai 或 Console 认证；Bedrock/Vertex/Foundry 不可用；`--channels` 只接受白名单插件，自建用开发标志；`-p` 或 SDK 下标志被忽略。「空闲时起新轮」是由官方示例推断，非逐字。
   - asyncRewake：「an `asyncRewake` hook that exits with code 2 wakes Claude immediately even when the session is idle」，stderr 作为 system reminder；仍受 `timeout`；仅 `type: "command"`。
   - Remote Control 是 claude.ai/App 经 Anthropic 服务器驱动本地会话，未见面向第三方进程的公开接口（只能说文档未见）。
   - 来源：`https://code.claude.com/docs/en/cross-session-messaging.md`、`channels-reference.md`、`channels.md`、`hooks.md`、`env-vars.md`、`remote-control.md`、`sessions.md`（同域 `/docs/en/`）。读取 2026-11-28。
2. 轮中：跨会话消息「reads the message between tool calls during an active turn」，接收端最多排队 50 条；channels 写「delivered together on the next turn」；asyncRewake 轮中边界文档未明说 → 未验证（作者本机有过观察，记录未公开）。
3. 包装：见总表；`SDKMessageOrigin` 类型注释称是「user-role message」的来源，含 `channel` 与 `peer` 两种（`agent-sdk/typescript.md`）。
4. 确认：channels 「Claude Code doesn't acknowledge notifications」，未加载为 channel 或被策略拦截时静默丢弃（`channels-reference.md`）。
6. 无人值守：`claude -p`、`--output-format`、`--input-format stream-json`、`--replay-user-messages`、`--resume`、`--session-id`、`--fork-session`、`--permission-mode`、`--bg`；没有 `--cwd`（`cli-reference.md`、`headless.md`、`agent-view.md`）。
7. 标识：`hooks.md`「Common input fields」；`env-vars.md` 的 `CLAUDE_CODE_SESSION_ID`（MCP 子进程保持生成时的 ID，`--continue`/无显式 id 的 `--resume` 可能拿到启动时的初始 ID）。

作者本机观察（Claude Code 2.1.311，记录未公开）：asyncRewake 能唤醒空闲会话，Esc 与拒绝权限不触发 hook。按待核实看；收件 socket 一侧的实测见 `claude-code-probes.md`。

### Codex CLI [官方原文，经检索读取]

- 版本信号：仓库 main `065e18b0`，最新 release `rust-v0.172.0`（2026-11-24）。文档已迁到 `https://learn.chatgpt.com/docs/`，`developers.openai.com/codex/*.md` 仍可取。app-server 被文档标为 experimental、不支持生产；WebSocket 传输 experimental。
1. `codex queue --thread <id|名字> --message "..."`（`.../codex/cli/reference.md`）；源码 `codex-rs/ext/queue/src/service.rs` 的 `on_thread_idle` → `dispatch_if_idle` → `start_turn_if_idle`，并每 10 秒检查 SQLite 数据版本以发现别的进程写入的排队项；协议 `thread/queue/add` 标 `#[experimental]`（`codex-rs/app-server-protocol/src/protocol/common.rs`）。app-server：`codex app-server --listen ws://...|unix://`，`codex --remote` 让 TUI 当客户端，外部客户端 `turn/start`（`app-server.md`）。hook：「Finishing a background hook doesn't start a new turn.」（`hooks.md`）。`codex mcp-server` 已移除（`mcp-server.md`）。
2. `turn/steer` 要 `expectedTurnId`，无活动轮则失败；生效边界文档未精确写 → 未验证。
3. 输入为 `UserInput`；`thread/inject_items` 可追加原始 item 且不起轮。
4. 响应见总表。
6. `codex exec`、`exec resume <id>`、`-C`、`--sandbox`、`--json`、`--skip-git-repo-check`；`--full-auto` 已不支持；完整审批标志表文档为动态渲染，未取到 → 未验证。
7. hook 输入含 `session_id`、`cwd`、`turn_id`；`notify` 参数含 `thread-id`；app-server 的 `thread.sessionId`（`hooks.md`、`config-advanced.md`、`app-server.md`）。

### Claude Agent SDK [官方原文，经检索读取]

- 流式输入：TypeScript 的 `query()` 接 async generator，`query.streamInput()`；Python 的 `ClaudeSDKClient.query()`。「A message you send during tool calls reaches Claude after those tool calls finish.」`priority` 为 `next`/`later`/`now`；`now` 且 `origin:{kind:"human"}`（v2.1.286+）会把可后台化的工作后台化，否则中断；`shouldQuery:false` 只追加不起轮。
- 来源：`https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode.md`、`typescript.md`、`python.md`、`hooks.md`、`agent-loop.md`。
- 无人值守：`cwd`、`resume`、`sessionId`、`permissionMode`、`allowDangerouslySkipPermissions`、`hooks`。

### dsh [包内源码，作者直接读；另引作者本机观察]

版本：`dsh --version` 输出 0.2.2-rc.1，即 npm 包 `@deepseek-ai/dsh@0.2.2-rc.1`。读取 2026-11-28。

1. 空闲唤醒：
   - 宿主实现 `$H/dsh-agent-loop/lib/index.js` 第 564-576 行：`send(message, target, wakeup)`；`steer` 为 `next-step` 并唤醒，`followup` 为 `next-turn` 并唤醒，`inject` 不唤醒。接口注释 `$H/dsh-agent/lib/types/runtime-types.d.ts` 第 220-227 行：「An idle driver starts a turn; a running driver consumes it at its next step boundary.」
   - 内置的外部入口：web profile 的会话控制器 `$H/dsh-api-session-controller/lib/index.js` 第 857-858 行按 `request.mode` 调 `agent.steer` 或 `agent.followup`，来源记为 `user-rpc`；SDK JSON-RPC 服务 `$H/dsh-sdk-jsonrpc-server/lib/index.js` 第 516 行对会话 `followup`，来源 `{kind:"user"}`；ACP `$H/dsh-acp/lib/index.js` 第 782 行。这三条的网络鉴权与外部可达性我没有读 → 未验证。
   - 前身 agentline 的 dsh 适配器就是插件 `steer`；空闲、运行中两种情形作者本机观察过（记录未公开）。
2. 运行中：`steer` 在下一个 step 边界；`followup` 排到下一轮。
3. 包装：用户消息，`source: {kind:"plugin:<name>", form:"relay"}`；`kind` 不能是 `"plugin"`；校验在异步落盘时发生，来源不合格会让之后每次落盘都失败（作者本机观察，记录未公开）。
4. 确认：`steer` 同步返回 `void`，无确认；可靠做法是 `await ctx.sessions.flush(session)`（宿主的 `dsh-schedule` 插件就这么写，`$H/dsh-schedule/lib/index.js` 第 1366、1391 行附近；作者读到 `followup` + flush 的片段）。
5. 退化：不需要。
6. 无人值守：`dsh headless --help` 的输出：`--session-id <id>`（未知 id 报错）、`--permission-mode <preset>`、`--approval-policy ask|never`、`--add-dir`、`--json`，任务文本可从 stdin 读。cwd：新会话取进程目录并写入 `meta.cwd`（`$H/dsh-headless/lib/index.js` 第 335-341 行）；恢复时 `header.cwd` 必须等于当前 cwd，否则报错（第 225-230 行）；子代理会话与带 agent preset 的会话不可被 headless 接管；会话在本进程里已 live 也不可接管。headless 用 `agent.followup`（第 361 行）。
7. 标识：`Session`、`sessionId`、header 的 `cwd` 与 `origin`（上面源码）；插件侧的 `SessionId`、`ScopeKey`、fork 的 `childSessionId` 没有在源码里核对，待核实。

### Gemini CLI [官方原文，经检索读取]

快照 `google-gemini/gemini-cli@60f8082b`（main）。
1. 检查过的入口都不是外部推入：hooks 由 CLI 自身生命周期触发（`docs/hooks/reference.md`）；MCP client 只处理 ToolListChanged / ResourceListChanged / PromptListChanged / Progress 四类通知（`packages/core/src/tools/mcp-client.ts` 第 425-481 行）；IDE companion 只有上下文与 diff 通知（`docs/ide-integration/ide-companion-spec.md`）；`--acp` 的客户端须是启动 CLI 的父进程（`docs/cli/acp-mode.md`）；a2a-server 是独立服务，能否接入已运行的 TUI 未验证。内部 `InjectionService` 仅进程内（`packages/core/src/config/injectionService.ts` 第 11-60 行）。
2. model steering（实验、默认关）：「delivered to the agent at the beginning of its next turn」（`docs/cli/model-steering.md`）。
3. `packages/core/src/utils/fastAckHelper.ts` 第 72-92 行：`User hints:` 与 `Background execution update:` 包装；注入后 role 未验。
5. 退化办法见总表；`AfterAgent` 返回 `deny` 的 `reason`「sent to the agent as a new prompt」，需防 `stop_hook_active` 死循环（`docs/hooks/reference.md` 第 163-184 行）。这些组合用法是推断，文档没写。
6. `-p`、`--output-format`（stream-json 的 `init` 含 session ID）、`-r <id> "query"`、`--approval-mode default|auto_edit|yolo|plan`；会话按项目隔离（`docs/cli/headless.md`、`cli-reference.md`、`session-management.md`）；cwd flag 与指定新会话 id 的 flag 未验证。
7. hook 输入基础字段 `session_id`、`transcript_path`、`cwd`（`docs/hooks/reference.md` 第 46-60 行）。

### OpenCode [官方原文，经检索读取]

快照 `anomalyco/opencode@2204311e`（dev）。仓库已从 `sst/opencode` 重定向。最新 release 列表 v2.4.2（2026-11-26）；`/releases/latest` 仍返回 v1.19.6，原因未查明，**不知道默认安装给用户的是哪一版 → 未验证**。V1 与 V2 的 server API 不兼容（迁移文档 `services/site/src/docs/content/migrate-v1.mdx` 第 609-617 行）。

**V2（现行）**
1. `POST /api/session/:id/prompt`（「Returns once the message is queued」）与 `/synthetic`（「a message the model reads as user input but the user didn't type, such as a notification」）；`resume !== false` 时 `wake(sessionID)`（`packages/protocol/src/groups/session.ts` 第 382-490 行；`packages/core/src/session/synthetic.ts`）。默认一个共享后台 server（`services/site/src/docs/content/cli/index.mdx` 第 47-50 行）；HTTP Basic，用户名 `opencode`，密码 `OPENCODE_PASSWORD`（`cli/web.mdx`）。
2. `Delivery = "steer" | "queue"`（`packages/schema/src/session-inbox.ts` 第 11-15 行）；规格 `specs/v2/session.md` 第 18-19 行。
3. `to-llm-message.ts` 第 276-277 行：`role:"user"`，内容就是 `message.text`；`description` 与 `metadata` 模型不可见。
4. 返回入队项，自带 `id` 重发返回原项，跨会话复用 id 返回 409。
6. `opencode run`（`--session`、`--continue`、`--fork`、`--auto`，`--yolo` 与 `--dangerously-skip-permissions` 为隐藏别名，`packages/cli-rs/crates/cli/src/args.rs` 第 626-631、828-843 行）；无 `--dir`；HTTP 建会话 `POST /api/session` 可带 `location:{directory}`、`permissions`、`parentID`（`session.ts` 第 194-228 行）；权限规则无匹配默认 ask，无人值守要 `--auto` 或预设规则（`permissions.mdx`）。
7. 插件 `ctx.location`、各 hook 的 `sessionID`（`build/plugins/server.mdx`）。

**V1（对照）**：`/tui/append-prompt`、`/tui/submit-prompt`、`POST /session/:id/prompt_async`（返回 204，无确认体）；轮中排队行为与包装 V1 文档未写 → 未验证（`services/site/src/docs/v1/content/server.mdx` 第 46-66、176、251-261 行）。

### Pi（earendil-works/pi）[官方原文，经检索读取]

快照 `earendil-works/pi@356d346e`（main），路径前缀 `packages/coding-agent`。与 `badlogic/pi-mono` 的改名关系：未核对（有说法称 301 重定向，没有核对）。
1. `docs/extensions.md` 第 1627-1679 行：`triggerTurn: true` 「If agent is idle, trigger an LLM response immediately」；`sendUserMessage` 在非流式时立即发送并起新轮。示例 `examples/extensions/file-trigger.ts`：`fs.watch` 一个文件后 `sendMessage(..., {triggerTurn:true})`。外部入口要扩展自写；RPC 模式（`--mode rpc`）是控制方作为父进程启动 Pi，不是接入已运行的 TUI；Pi 自带的 IPC 未发现，不等于不存在。
2. `deliverAs`：`steer`「after the current assistant turn finishes executing its tool calls, before the next LLM call」；`followUp`「only when agent has no more tool calls」；`nextTurn`；`sendUserMessage` 流式时必须指定 `deliverAs`，否则被拒（第 1644-1679 行）。启动窗口内也算 busy（第 336 行）。
3. `docs/message-types.md` 第 221-240 行；`src/core/messages.ts` 的 `case "custom"` 转 `{role:"user", content}`。
4. 返回类型 `void`（`src/core/extensions/types.ts` 第 1787-1803 行）；`before_agent_start` 的 `event.messageType` 可观测；RPC `prompt` 返回 `disposition: started|queued|handled`（`docs/rpc-commands.md` 第 36-44 行）。
6. `docs/cli.md` 第 8-111 行；`docs/security.md` 第 3 行「it does not ask for approval before every tool call」；`docs/sessions.md`：会话记录创建时的目录，不会改。
7. `docs/extensions.md` 第 1179-1213、1355-1379 行。会话替换时旧扩展实例被销毁重载，采集的 `sessionManager` 引用会过期（第 1479 行）。

### Goose（aaif-goose/goose）[官方原文，经检索读取]

旧 goosed 路由不在 crates 里，现为 `goose serve`（`documentation/docs/guides/remote-goose-server.md` 第 9 行；`crates/goose-cli/src/cli.rs` 第 873-930 行：host 默认 127.0.0.1，port 默认 3284，`/acp`，头 `X-Secret-Key`）。
1. 对已加载 session 发 `session/prompt`，`on_prompt` 调 `start_active_run`（`crates/goose/src/acp/server.rs` 第 2266-2300 行）。交互式 `goose session` 只 grep 过 `session/mod.rs`，没有找到对外入口，不是通读，未验证。hook 不能注入（`hooks.md`）。
2. steer：`crates/goose-acp-types/src/custom_requests.rs` 第 220-242 行；运行中再发 `session/prompt` 报错要求改用 steer（`server.rs` 第 1897 行）；run 结束时 `discard_pending_steers`（第 1905-1910 行）；下一次模型调用并入：只有测试证据（`crates/goose/src/agents/state_machine/tests/steering_lifecycle.rs` 第 10-40 行）。
6. `goose run` 选项见 `documentation/docs/guides/goose-cli-commands.md` 第 421-455 行；`GOOSE_MODE`（`environment-variables.md` 第 257 行）；ACP `session/new` 要求绝对 cwd（`crates/goose/src/acp/server/new_session.rs` 第 47-51 行）。
7. MCP `_meta`（`crates/oi-kit-agent/src/mcp/client.rs` 第 4-6、960-968 行）；stdio 扩展是否同样拿到：未验证。

### Cline（cline/cline）[官方原文，经检索读取]

已重构为 `@cline/*` SDK + hub/spoke。
1. hub 默认 `127.0.0.1:25463`、路径 `/hub`（`docs/sdk/architecture/hub-spoke.mdx` 第 7、38、130 行；`sdk/packages/core/src/hub/discovery/defaults.ts` 第 11-13 行）；命令 `run.start`、`run.enqueue`（`sdk/packages/core/src/hub/server/handlers/run-queue-handlers.ts`）；空闲时直接执行（`sdk/packages/core/src/runtime/host/local-runtime-host.ts` 第 1270-1335 行）。`backendMode` 默认 `auto`，回退进程内时外部进不去（`hub-spoke.mdx` 第 71 行）；VS Code 扩展用 `backendMode: "local"`（`apps/vscode/src/sdk/vscode-session-host.ts` 第 176-177 行）。hub 鉴权 token 细节未读 → 未验证。
2. `delivery: "queue"|"steer"`（`sdk/packages/core/src/runtime/turn-queue/pending-prompt-service.ts` 第 10 行）；steer 会中止当前模型生成（`sdk/packages/agents/src/agent-runtime.ts` 第 646-647 行），在下一次请求边界并入（第 1702-1710 行）。
6. `docs/cli/cli-reference.mdx` 第 22-54 行。
7. `sdk/packages/shared/src/hooks/events.ts` 第 168-195 行；插件 `docs/sdk/plugins.mdx` 第 137-198 行。

### OpenHands [官方原文，经检索读取]

权威服务端在 `OpenHands/software-agent-sdk`（主仓库 README 第 219 行声明）。
1. `POST /api/conversations/{id}/events`，`run: true`（`openhands-sdk/openhands/sdk/conversation/message_request.py` 第 9-20 行；`openhands-agent-server/openhands/agent_server/event_router.py` 第 262-324 行）；WebSocket `/sockets/events/{id}`，首帧 `{"type":"auth","session_api_key":...}`（`sockets.py`）；运行容量满返回 429 但消息已保存，应重试 `/run`（`event_router.py` 第 275-285 行）；已在运行再 `/run` 返回 409。
2. `local_conversation.py` 第 2437-2480、2760-2770 行；工具调用与结果之间的精确落点未验证。
3. 第 2455-2460 行断言只收 user；`agent_server/message_sender.py` 第 14-24 行的跨会话前缀。
6. `conversation/request.py` 第 226-290 行；`conversation_service.py` 第 1950-1952、1648-1657 行（`initial_message` 创建时 `run=False`，之后须再触发）；CLI 在独立仓库 `OpenHands/OpenHands-CLI` README。headless CLI 的 cwd 参数未验证。

### Hermes Agent [官方原文，经检索读取]

路径前缀 `https://github.com/NousResearch/hermes-agent/blob/main/website/docs/`。
1. `user-guide/features/plugins.md`「Injecting Messages」（约 1158-1200 行）：「If the target session is **idle**, the message starts a new turn.」需 `allow_gateway_injection: true`；`session_key` 须指向已存在且属本 profile 的 gateway 会话；注入文本不能触发斜杠命令、审批。外部进程：`developer-guide/gateway-internals.md`「Local control socket」约 483 行起，与 `gateway-local-sessions.md` 约 85 行；socket 为 0600，同一 OS 用户。HTTP API server 不行（`user-guide/features/api-server.md` 约 502-512 行：「they cannot bind a session that another surface owns」，409）。
2. 注入排队等下一轮；busy 模式 `interrupt|queue|steer`（`user-guide/messaging/index.md` 约 530-545 行）；`gateway-internals.md` 约 173-190 行的 `session.steer` / `session.redirect`。
3. 注入后模型上下文的原文包装只读到 `[role]` 前缀 → 未验证具体拼装。
6. `reference/cli-commands.md` 约 128-196 行；`user-guide/configuration.md` 约 3215-3233 行；`user-guide/features/cron.md`。
7. `user-guide/features/hooks.md` 约 460、484 行；`plugins.md` 约 139、1249 行。

### OpenClaw [官方原文，经检索读取]

路径前缀 `https://github.com/openclaw/openclaw/blob/main/`。
1. `docs/cli/system.md`：`--mode now`，默认目标 main 会话；`--session-key` 拒绝格式错误的 key、未知 agent、subagent 会话，不回退 main；事件队列不落盘、上限 20（`src/infra/system-events.ts`）。`docs/gateway/protocol/rpc-session-control.md` 约 140 行：steer 发送「injects the message into that session's direct active run, or starts a new turn when the session is idle」。`docs/gateway/openai-http-api.md` 约 95 行。`openclaw message` 只是向 IM 渠道发出站消息，不进 agent 会话（`docs/cli/message.md`）。
2. `docs/concepts/queue-steering.md`：steer 追加在工具结果之后、下一次 LLM 调用前，不打断已在运行的工具；顺序模式下未开始的尾部工具调用被跳过。
3. `src/auto-reply/reply/session-system-events.ts` 约 84-142 行：`System:` 行；最终在 user 轮还是 system prompt 未验证。
4. `rpc-session-control.md` 约 142 行：`messageSeq` 才是已提交回执；`docs/concepts/session-tool.md` 约 517 行：确认到 transcript 持久化，不是模型消费。
6. `docs/cli/agent.md`：`agent exec`（「the recommended headless entry point for CI and coding automation」）。
7. `docs/plugins/hooks.md` 约 157、250 行：`agentId`/`sessionKey`/`runId` 「may be absent」。

### OpenAI Agents SDK [官方原文，经检索读取]

仓库 `openai/openai-agents-python`、`openai/openai-agents-js`（main）。只读了 running_agents、sessions、results、streaming、human_in_the_loop 文档与 lifecycle/run_context/run_state 源码，没有通读 `run.py` / `run.ts`，运行中入队接口是否存在（含未文档化的）→ 未验证。
- 暂停后插入：`docs/results.md`「Add input before resuming」约 146-162 行；`src/agents/run_state.py` 约 1066 行；JS 的 `packages/agents-core/src/runState.ts` 约 3226 行。
- `result.cancel(mode="after_turn")`（`docs/streaming.md` 约 61 行）。
- `RunState` 序列化可跨进程；恢复要重建同样的 agent graph，快照不做认证（JS `human-in-the-loop.mdx` 约 94-141 行）。
- Realtime 的 `RealtimeSession.send_message()` 是另一类会话（`docs/realtime/guide.md` 约 148-186 行）。
- 标识：`src/agents/memory/session.py` 约 77 行；hook 上下文没有 session id（`src/agents/run_context.py` 约 176-199 行）。

## 未验证清单（汇总）

- Claude Code：channels 空闲起新轮（推断）、轮中边界；asyncRewake 轮中边界；inbox socket 线上格式；模型侧精确 role；父会话 id；cwd 的官方说法。
- Claude Agent SDK：`origin` 的模型侧包装；Replay 发出时机；对他人 TUI 会话的注入通路。
- Codex：无 daemon 本地 TUI 能否被 `codex queue` 唤醒；第二个 app-server 连接对已显示线程的行为；steer 精确边界；来源标签；exec 完整审批标志；hook 环境变量。
- dsh：web profile / SDK JSON-RPC / ACP 的外部可达性与鉴权；插件侧标识（引自笔记，未复核）。
- Gemini CLI：注入后 role；a2a-server 是否接入已运行会话；指定 cwd 与指定新会话 id 的 flag；父会话。
- OpenCode：TUI 是否实时渲染外部投递；V1 轮中行为；默认安装版本；`session.get` 字段。
- Pi：`pi-mono` 改名关系；是否有内置 IPC；`--cwd` 之外指定新会话目录的方式。
- Goose：交互式 `goose session` 的外部入口；steer 出队精确点位与文本包装；`goose run` 的 cwd；stdio 扩展的标识。
- Cline：VS Code 扩展外部入口；hub 鉴权；`formatModePrompt` 包装。
- OpenHands：工具调用与结果之间的落点；headless CLI cwd；SDK hook 能否注入。
- Hermes：注入后模型上下文的原文包装；`session_key` 能否被外部枚举。
- OpenClaw：system event 的最终位置；权限模式开关；hook 读 cwd；`chat.inject` 语义。
- OpenAI Agents SDK：未文档化的运行中入队接口；`SandboxAgent` 行为。
