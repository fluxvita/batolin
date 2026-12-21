# dsh 调研记录（只读部分，0.3.0-rc.4）

> 状态：调研记录草稿（#45），做于 2026-12-18，macOS（Apple Silicon）。只做了不装东西、不改用户配置、不耗额度的部分：用 `npm pack` 下载 `@deepseek-ai/dsh@0.3.0-rc.4` 和它依赖的 `@deepseek-ai/*` 包，解包静态阅读，没有运行、安装或导入其中任何代码；在临时的 `HOME`、`DSH_HOME` 下看本机 dsh 的版本和帮助；只看用户 `~/.dsh` 的目录结构，凭据文件只记存在。逐文件的对照由一个子代理做，下面标「核对过原文」的几处是本文作者自己又读过的。§7 列的实测，2026-12-19 经用户同意做了大部分，结果在 §8。
>
> 先前对 0.2.2-rc.5 的静态读码见 [`dsh.md`](dsh.md)，下文只写 0.3.0-rc.4 和它的不同，以及新的发现。缩写 `P` 是 `@deepseek-ai/`，版本都是 `0.3.0-rc.4`。

## 结论

- **实测（§8）确认了 sdk 和插件两条路都走得通**：
  - sdk：会话正忙时再 `session/prompt` 会排队成下一轮；人开着的会话接不过来（`already owned by an active write handle`），关掉之后能接上，历史完整。
  - 插件：`steer` 在这一轮的下一步之前进会话；`followup` 在空闲时立即叫醒新的一轮；来源 `plugin:batolin` 照常写进会话，字面量 `plugin` 让那一轮以 `error` 结束。
  - 审批挂着时会话状态仍是 `running`，没有「等人」这个状态，要看审批事件。
- **版本跑得很快，适配器要对准 0.3.0。** npm 上 `latest` 是 0.3.0-rc.4（2026-12-17），0.3.0 的 rc 两三天一个。本机装的是 0.2.2-rc.1。batolin 0.3.0 接 dsh，应以 dsh 0.3.0 为准。
- **`dsh.md` 的结论在 0.3.0-rc.4 里大体不变**（§2）：
  - ACP 的起法、方法、能力声明；
  - `stopReason` 的映射：一轮出错照样回 `end_turn`；
  - 同一会话同时只能有一个 `session/prompt`；
  - 权限选项只有允许一次、拒绝一次；
  - 插件的唤醒原语 `followup`、`steer`、`inject`；
  - 插件能看到的事件；
  - headless 的参数和退出码。
- **新的 `sdk` profile 可能比 ACP 更合适**（§3）：`dsh --profile sdk` 在 stdio 上跑换行分隔的 JSON-RPC，有 `session/prompt`、`session/query`、`session/resume`、`session/wait`，并转发一轮结束、agent 状态、审批请求等事件。
- **送进会话的消息，来源要用 `plugin:<名字>` 这种「生产者自有」的 kind**（§4，核对过原文）。`kind` 是字面量 `plugin` 的会被拒；据一份插件说明的经验，拒在写盘那一步，整轮报废。
- **仍然没有出厂的 `tui` profile**：出厂模板是 `acp`、`web`、`headless`、`sdk`、`sdk-preset`、`sdk-minimal`、`cua-mcp`。帮助里的 `dsh tui` 是把 `tui` 当作用户自建 profile 的例子。

## 1. 本机现状（只看结构）

- `dsh` 在 `~/.local/share/dsh/bin/dsh`，版本 0.2.2-rc.1，自带一份 Node（`~/.local/share/dsh/node-v24.22.1`）。
- `~/.dsh` 有 `.credentials.yaml`（只记存在，没有打开）、`profiles/`（几个用户自建的 profile）、`plugins/`、`sessions/`、`storages/`、`attachments/`，另有一个第三方插件的本地消息中转（常驻进程和 socket）。
- `dsh --version`、`--help` 在临时 `HOME` 下跑，没有写任何文件，也没有留下进程。

## 2. 和 `dsh.md`（0.2.2-rc.5）的对照

- **ACP**：
  - 起法相同：`dsh --profile acp` 或 `dsh acp`（`P dsh src/args.ts:13`）。
  - 方法相同：`initialize`、`authenticate`（什么都不做）、`session/new`、`list`、`resume`、`close`、`set_config_option`、`prompt`，通知 `session/cancel`。没有 `session/load` 和 `session/set_mode`（`P dsh-acp lib/index.js:1297-1310`）。
  - 能力声明另有 `mcpCapabilities {http}` 和 `promptCapabilities {image, audio: false, embeddedContext: false}`；`dsh.md` 没记这两项，分不清是不是新加的。
  - `stopReason` 映射相同（`:495-505`），一轮在途时的报错相同（`:742`），权限选项相同（`:1104-1110`）。
  - `session/list` 有小改：按建立时刻倒序、用游标分页（`:1236-1262`）；仍然跳过正在用的会话和子 Agent 的会话，仍然只回 `{sessionId, cwd}`，不带标题。
- **唤醒原语**：相同（`P dsh-agent-loop lib/index.js:599-613`），被取消之后的唤醒降为下一轮（`:600-601`）。`ctx.sessions.flush`、`agent.whenIdle()` 相同。
- **事件**：
  - 和 `dsh.md` 相同的：`turn/start`、`turn/end` 及其原因；`agent/status`、`agent/created`、`agent/disposed`、`agent/error`；`approval/request`、`approval/asked`、`approval/decided`。
  - 新看到的：`agent/inbox/spliced`（在 sdk 服务里），没有细读。
- **会话**：`DSH_HOME` 和会话 id 的形状相同（ACP 的是 UUID，headless 的是 `session-<uuid>`）。`ctx.sessionTitle` 还在；命令行、ACP、SDK 都没有列出标题的地方（sdk-app 的 README：「the SDK exposes no title surface」）。`sessions/` 下的目录结构这次没有重读。
- **headless**：参数和退出码相同（`P dsh-headless lib/startup.js:37-89`，`lib/index.js:376`）。

## 3. sdk profile

- 起法：`dsh --profile sdk`（另有 `sdk-preset`、`sdk-minimal`），在 stdio 上跑换行分隔的 JSON-RPC（`P dsh-sdk-app`、`P dsh-sdk-jsonrpc-server`）。
- 方法（`P dsh-sdk-jsonrpc-server lib/index.js:893-925`，核对过原文）：
  - `initialize`；
  - `session/prompt`、`session/query`；
  - `session/resume`：`{sessionId, permissionMode?}`，参数不认识就报错；
  - `session/wait`：`{sessionId}`；
  - `session/working-directory/get`、`set`。
- 转发的事件：`session/event`、`turn/end`、`agent/status`、`approval/request`、`agent/error`。
- 没读到的：会话正忙时 `session/prompt` 是排队还是报错；`session/query` 和 `session/prompt` 的区别；能不能接到一个由别的进程（例如交互界面）开着的会话上。
- 和 ACP 一样，stdout 归客户端独占，一个进程服务一个宿主。

## 4. 消息的来源（`source.kind`）

- 规则（`P dsh-session-format-v3-to-v4 lib/index.js:124-127`，核对过原文）：`kind` 必须是非空字符串，且不能是字面量 `plugin`，否则抛 `format v4 message requires a producer-owned source kind`。注释说这是在会话采纳一条事件之前，对每个持久的消息槽做的校验。
- 合格的写法：`plugin:<插件名>`；迁移代码就把 v3 的未知插件来源改写成这种形状（`:86-93`）。首方的 kind 用自己的名字：`schedule`、`goal`、`webhook`、`agent-message`、`team-message`、`user-approval`、`hooks-codex`、`hooks-claude-code` 等（`:62-84`）。
- 后果：本机一个第三方插件的说明记下了它踩过的坑（2026 年 10 月，dsh 0.2.0 一代，本次没有复核）。来源写成老的 `kind: "plugin"` 会在写盘时被拒，报废的是整个正在跑的一轮，`steer` 和 `followup` 都一样；用假的 Agent 做测试抓不到，因为写盘校验不在回路里。
- 给模型看时仍然一律是 `user` 角色、正文原样（`dsh.md` §7），所以 4.6 的消息块怎么写，模型就看到什么。

## 5. 本机那份插件说明里另外几条经验（未复核）

- 插件按会话状态选唤醒原语：Agent 在跑用 `steer`，空闲用 `followup`。
- 插件只在进程启动时挂载，改了要重启那个 profile。
- 一个 profile 里插件只挂载一次（进程级），状态要按会话分键；否则同一进程的第二个会话「能发不能收」。
- 插件引用的 `@deepseek-ai/*` 要和宿主是同一代：插件的 peer 依赖在运行时从 `~/.dsh/plugins/node_modules/@deepseek-ai` 解析，dsh 升级后那里要跟着指过去。

## 6. 对适配器的含义（判断，待实测确认）

- **两条路**：
  - batolin 启动的席位：适配器起 `dsh --profile sdk`（或 ACP），持有那个进程，经 JSON-RPC 送消息、看事件。这和 0027 的「ACP 持有的席位」是同一类。
  - 人自己开的会话：只能靠插件，由插件连到 batolin 的本机进程，空闲时 `followup`、在跑时 `steer`，来源写 `plugin:batolin`。
- **成败**：ACP 回 `end_turn` 分不出成败，要看 `turn/end` 的原因（`completed`、`error` 等）。sdk 直接转发 `turn/end`。
- **确认**：插件路径下 `followup` 之后 `flush`，得到 `false` 就是没写进会话。
- **一轮在途**：同一会话不能再 `session/prompt`，送消息要排到这一轮之后（对应 `turn`），或走插件的 `steer`（对应 `now`）。
- **认领**：`session/list` 不带标题，按名字认领要从插件里读 `ctx.sessionTitle`。

## 7. 实测计划（2026-12-18 定，做了的结果在 §8）

下面每一项都要装东西、改用户配置或耗额度，都要先当面问用户：

1. **dsh 的版本**：本机是 0.2.2-rc.1，要把它升到 0.3.0 那一代，还是在临时目录里另装一份 0.3.0-rc.x 只给实测用。
2. **凭据**：实测要 DeepSeek 的账号或 API key。我们不读、不复制 `~/.dsh/.credentials.yaml`，所以不能把它搬进临时的 `DSH_HOME`。可选的做法：
   - 用户在实测那个终端里自己 `export` 一个 key（凭据查找顺序里有进程环境）；
   - 或者在用户的 `~/.dsh` 里新建一个实测专用的 profile，这算改用户配置。
3. **sdk profile**：
   - 起一轮；
   - 会话正忙时再 `session/prompt` 的行为；
   - `session/resume` 接一个由交互界面开着的会话；
   - `turn/end` 在失败时的原因。
   约 3 轮。
4. **插件路径**：在实测用的 profile 里装一个最小插件，验证 `followup`、`steer`、`flush`、`plugin:batolin` 来源能写进会话，以及 `turn/end`、`agent/status` 的实际顺序。约 2 轮。装插件要改那个 profile 的 `package.json`，只在实测专用的 profile 里做。
5. **ACP 和 headless 续接同一个会话时历史是否完整**（`dsh.md` 遗留）。约 1 轮。
6. **权限请求挂着时 `agent/status` 报什么**（`dsh.md` 遗留）。约 1 轮。

## 8. 实测（2026-12-19）

经用户同意，按普通用户的装法做：`npm install -g @deepseek-ai/dsh@0.3.0-rc.4` 装进用户当前的 Node，放行四个依赖的安装脚本（`node-pty`、`protobufjs`、`koffi`、`@deepseek-ai/dsh-subprocess-local`，npm 默认不跑，会提示）。用户本机另有一份专给自己的终端界面用的 dsh（0.2.2-rc.1，自带 Node，在 PATH 里排在前面），没有动。

- **数据目录**：两份 dsh 默认共用 `~/.dsh`，0.3.0 可能改写共用的存储，所以实测给 dsh 一个临时的 `HOME`，用户在 0.3.0 的 `web` 里照新用户的流程配好模型和 key，batolin 不经手。实测完连目录一起删掉。
- **模型配置按 profile 分开**：用户在 `web` 里选的提供方和模型写在 `profiles/web/cordis.patch.yml`，`sdk` profile 看不到。实测用 `dsh --profile sdk --patch <web 的那份>` 叠上；凭据在 `DSH_HOME` 一级，各 profile 共用。适配器起 sdk 进程时也要解决「用哪份模型配置」。
- 模型 `deepseek-v4.1-flash`，共约 8 轮。

**sdk profile**（`dsh --profile sdk`，stdio 上的 JSON-RPC）：
- `initialize {cwd, provider, model}` 之后，`session/prompt {sessionId, contentBlocks}` 由客户端定会话 ID（`session-<uuid>`），立即回 `{messageId}`，不等这一轮。
- **会话正忙时再 `session/prompt`**：同样立即回 `messageId`，消息进收件箱；当前这一轮结束（`turn/end`，`reason.kind` 为 `completed`）后紧接着开下一轮，不插进当前这一轮，不报错。
- 通知：`session.event`（每个会话事件，`turn/start`、`turn/end {turn, reason}`、`tool/call`、`tool/result`、`approval/asked`、`approval/decided` 等）和 `session.status`。`session.status` 只在忙闲切换时报 `running`、`idle`，连着跑两轮只报一次 `running`、一次 `idle`。`session/wait` 等到空闲（含排着的下一轮）才回。
- **审批**：`initialize` 带 `approvalRequests: true`，会话按 `read-only` 接续后让模型写文件，服务端向客户端发 `approval/request {sessionId, toolName, callId, reason}`。挂着的 8 秒里 `session.status` 一直是 `running`，只有 `approval/asked` 事件；答 `{outcome: "rejected"}` 之后是 `approval/decided`，模型拿到失败的工具结果，这一轮照常以 `completed` 结束。默认的预设允许写临时目录，那一次没有出审批。
- **接续人开着的会话**：用户在 `web` 里开着一个会话时，`session/resume` 回 JSON-RPC 错误 -32603 `session "…" is already owned by an active write handle`，不另开一个；用户关掉 `web` 之后 `session/resume` 回 `{}`，再 `session/prompt` 是第 2 轮，模型答得出第 1 轮里让它记住的词。
- `shutdown` 之后进程退出，返回码 0。

**headless 续接**：`dsh headless --session-id <web 开的会话>` 不耗额度就退出（返回码 1）：`session "…" runs under agent preset "standard", which the one-shot runner does not compose`。headless 接不了 `web`、`sdk` 建的会话。ACP 续接没有测。

**插件路径**：一个最小插件（`package.json` 声明 `engines.dsh`、`peerDependencies` 和 `dsh.bundle.patch`，那份 patch 用 `insert` 把自己加进 profile），用 `dsh plugin --profile <实测 profile> add file:<目录>` 装进一个由 `sdk` 模板建的实测 profile。没有 `dsh.bundle` 时只当普通依赖装，不加载（会提示）。插件在 `agent/created` 记下 agent，用 `createUserMessage`（`@deepseek-ai/dsh-llm`）造消息，送完调 `ctx.get("sessions").flush(agent.session)`：
- **`steer`，一轮在跑时**：立即进收件箱（`agent/inbox/spliced`），在当前这一步结束（工具结果回来）之后、下一步之前进会话，还在这一轮里；模型读到了。
- **`followup`，空闲时**：立即叫醒新的一轮（`turn/start`，`agent/status` 变 `running`），不用客户端再发什么；模型读到了。
- 两条消息在会话记录里的来源都是 `plugin:batolin`；`flush` 正常回来。
- **来源写字面量 `plugin`**：`followup` 本身不报错，叫醒的那一轮在写盘时失败，以 `turn/end {reason: {kind: "error", error: {message: "format v4 message requires a producer-owned source kind"}}}` 结束，没调模型；插件里的 `flush` 抛同样的错。之后 sdk 的 `shutdown` 也回这个错，进程 20 秒没退出，按 pid 停掉。这条坏消息卡在收件箱里，挡住了正常的退出：适配器绝不能写错来源。
- 顺序：每一轮都是先 `turn/end`，后 `agent/status idle`（插件和 sdk 客户端看到的一样）。

**没有测的**：ACP 续接同一个会话；`turn/end` 的 `error` 之外别的失败原因（例如额度用完、网络错误）；插件在 `web` 这种多会话的 profile 里按会话分键。

## 9. 适配器的实现计划（判断，交 design 写规格）

依据是 §8 的实测和对 0.3.0-rc.4 的静态阅读。凡是标「待定」的，是规格要做的选择；标「待测」的，要再实测。

**宿主声明**（4.14）：
- `accounts`：`config_dir`，`account_env` 为 `["DSH_HOME"]`（不设时 `~/.dsh`）。凭据、会话、存储都在 `DSH_HOME` 一级，各 profile 共用；profile 不是账号，是一种「应用的组合」（`web`、`sdk`、`acp`、用户自建的），由席位的 `start` 选。
- `instances`：`resident`。batolin 启动的实例是一个常驻的 `dsh --profile sdk` 进程；建议一个席位一个进程，不让几个席位共用一个：
  - 一个进程里一条坏消息会挡住整个进程的退出（§8 插件那条），共用时会连累别的席位；
  - dsh 的命令执行工具不设能认出会话的环境变量，席位的环境变量（4.11 接入约定里的 line、席位名、凭据）只能经进程环境带给会话里的命令，一个进程一个席位才对得上。
- `host_process`：`exe` 为 `dsh`（npm 装的是 `node …/@deepseek-ai/dsh/lib/bin.js`，要按参数认，待测）。
- `session_env`：dsh 不设会话变量，留空；见下面「认定调用方」。
- `attach_command`、`open_command`：都没有。`dsh web` 没有指定会话的参数，0.3.0 不出厂终端界面。界面写明在 dsh 的 web 里打开它。
- `transcript`：`true`（见下）。

**发现与认领**：
- batolin 启动的：会话 ID 由适配器自己定（`session-<uuid>`，`session/prompt` 时建立），启动即知道，不用扫描。
- 人自己开的：只能经插件。插件装进人用的 profile（例如 `web`），在 `agent/created` 时看到 agent 和会话 ID，从会话事件里的 `session/title` 拿标题，按 `<line>:<席位>` 认领（4.2），像 Claude Code 的 hook 一样连本机进程。
- 不经插件只能「看」：`DSH_HOME/sessions/<工作区>/session-<ID>/` 下有会话记录和 `session.lock`（POSIX 上不阻塞地加锁），锁被持有就是有进程开着它。标题要从记录里读 `session/title` 事件。这只够列出、判断开没开着，送不了消息。
- 人在 web 里开着的会话，适配器接不过来（`session/resume` 被拒，§8），只能经插件送；人关掉之后，适配器能按需用 sdk 接续。

**送消息**（4.6、4.14 的投递方式）：
- sdk 的 `session/prompt`：空闲时叫醒新的一轮，忙时排成下一轮，对应 `turn`；sdk 没有 `steer`。
- 插件：
  - `steer`：在当前这一步之后进会话、仍在这一轮里，对应 `now`；
  - `followup`：空闲时自己叫醒新的一轮，忙时排到下一轮，对应 `turn`；
  - `inject`（进下一步、不叫醒），可以做 `passive`，待测。
- 确认：插件送完调 `ctx.get("sessions").flush(session)`，正常回来就是已经写进会话记录，`confirms` 可以为 `true`；抛错就是没送到。
- **来源是护栏，要有测试**：来源固定写 `plugin:batolin`，由一个常量给出，构造消息的地方只认它；写成字面量 `plugin` 会让被叫醒的那一轮以 `error` 结束，坏消息卡在收件箱里，连进程都退不出（§8）。测试断言送出的每条消息的来源都是这个常量，并做变异检查。sdk 的 `session/prompt` 由 dsh 自己写来源（`user`），不经这个常量。
- sdk 送的消息在会话里的来源是 `user`，模型和人都会当成用户说的；插件送的是 `plugin:batolin`。和 Antigravity 一样，4.6 的包装是唯一的反证。

**状态**（4.7）：
- 忙闲：sdk 是 `session.status` 的 `running`、`idle`；插件是 `agent/status`。
- 一轮结束：`turn/end {turn, reason}`，`reason.kind` 为 `completed` 或 `error`（带 `error.message`）。先 `turn/end`、后 `idle`。别的失败原因（额度、网络）待测；归类之前只报一轮结束。
- 问题（`question`）：dsh 没有「等人」这个状态，审批挂着时仍是 `running`。sdk 由客户端收 `approval/request {toolName, callId, reason}`；插件看 `approval/asked`、`approval/decided` 事件。
- sdk 的审批归客户端答，也就是适配器。适配器不替人批准：
  - 待定：`initialize` 不开 `approvalRequests` 时由谁决定（默认处理，待测），还是开着、转成 `question` 信号、等人经 batolin 或 dsh 的 web 答。
  - 权限模式按席位声明里的 `permission_mode` 选预设（`read-only`、`workspace-write`、`danger-full-access`），`skip_permission_modes` 为 `danger-full-access`。

**按需启动与续接**（4.8）：
- 启动：`start.argv`（例如 `["dsh", "--profile", "sdk"]`）加上 `cwd` 起进程，`initialize`，新会话第一句是 `start.prompt`。
- `initialize` 必须给 `provider` 和 `model`，sdk 不替你选，见下面「模型配置」。
- 续接：`session/resume {sessionId, permissionMode?}`；适配器重启后照它接上。
- 停：`shutdown`，等进程退出，超时按 pid 停。

**认定调用方**（4.2）：会话里的 Agent 调 `batolin` 时，batolin 启动的实例靠进程环境里的席位变量认出（一个席位一个进程）；人自己开的会话没有会话变量，命令行认不出调用方，只能靠插件把消息送进去、回复走 `batolin reply` 时按 4.2 当作未认领的会话处理，待定。

**会话记录**（0036 的 `transcript`）：
- 在 `DSH_HOME/sessions/<工作区>/session-<ID>/session.v4.jsonl.zstd`，按批追加，每批一个 zstd 帧。Node 24 的 `zlib` 能解 zstd，所以能逐帧往后跟；共用的跟读器要加一个「按 zstd 帧而不是按行」的读法。
- 分类：`user/message` 来源为 `user` 的是 `user`，来源为 `plugin:batolin` 的是 `batolin`；`assistant/message` 是 `assistant`；`tool/call`、`tool/result` 是 `tool_call`、`tool_result`。别的来源（`time-context`、`runtime-context`、`skill-catalog` 等，dsh 自己加的提示）和别的事件跳过。
- 格式名里带版本（`format v4`），dsh 有从 v0 一路迁移的代码，换版本要重新核对。

**信号**（4.14 `observed`）：
- 上下文：每次请求有 `request/context` 事件，带 `contextWindow`；用量在 `assistant/message` 的 usage 里，具体字段待核对。
- 额度：dsh 按提供方取模型，没有统一的额度出口，报 `unknown`。

**模型配置（待定，交 design）**：用户在 `web` 里选的提供方和模型，写在 `profiles/web/cordis.patch.yml`，别的 profile 看不到；`initialize` 又要求明说 `provider`、`model`。可选的做法：
1. 席位的 `start.argv` 由用户写全，例如 `["dsh", "--profile", "sdk", "--patch", "<他的 web 那份>"]`，另在席位声明里写 `provider`、`model`。batolin 只照声明传参，不读用户的配置。代价：用户要知道这些名字，换模型时要改两处。
2. 建议用户为 batolin 的席位建一个专用的 profile（`dsh --profile batolin --from-default-profile sdk`，在里面配好模型），`start.argv` 指向它；`provider`、`model` 仍写在席位声明里。和 1 一样不碰用户的配置，profile 和日常用的分开。
3. 适配器读用户的覆盖层，自己找出提供方和模型。要读用户的配置文件，提供方的配置里可能还有密钥；不建议。
4. 用 `dsh --profile web --dump-config` 让 dsh 自己输出组合后的配置再取。等于 3，只是换了个读法，输出里同样可能有密钥；不建议。

倾向 2，1 作为它的简化写法。

