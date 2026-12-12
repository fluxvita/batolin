# dsh 0.2.2-rc.5 的入口：静态读码

> 状态：调研材料，只调研事实，不做设计。用于 dsh 的适配（[#45](https://github.com/fluxvita/batolin/issues/45)、[#16](https://github.com/fluxvita/batolin/issues/16)）和 ACP 适配器（[#24](https://github.com/fluxvita/batolin/issues/24)，见 `acp.md`）。
>
> 读取日期：2026-12-12。核对方式：用 `npm pack` 下载 `@deepseek-ai/dsh@0.2.2-rc.5` 和它依赖的 `@deepseek-ai/*` 包（同一版本），解包后直接读，没有运行任何代码。行号是读取时的行号。下文的缩写 `P` 是 `@deepseek-ai/`，未注明版本的都是 `0.2.2-rc.5`。stopReason 的映射、「已有一轮在途」的报错、权限选项这三处作者另外核对过原文，其余未逐条复核。「未找到」表示在读过的包里没找到，不是确认没有。
>
> 早先对 0.2.2-rc.1 的读码见 `host-wake-capabilities.md` 的 dsh 一节；两者不一致时以本文为准。npm 上另有 `0.3.0-alpha.1`，本文没有读。

## 结论

- rc.5 里最适合 batolin 的入口是 **ACP**：`dsh --profile acp`（也可以写 `dsh acp`）。它建的会话和别的 profile 存在同一处，`dsh headless --session-id` 能续接。
- 对 batolin 有影响的三点：
  - **一轮出错也回 `end_turn`**，不能凭 `stopReason` 判断成败；
  - **同一会话同时只能有一个 `session/prompt`**，没有插进正在跑的一轮的方法；
  - **权限请求只有「允许一次」「拒绝一次」两个选项**。
- 经插件唤醒会话的原语（`steer`、`followup`、`inject`）和确认的办法（`ctx.sessions.flush`）同 rc.1。
- rc.5 没有出厂的 `tui` profile。帮助里的 `dsh tui --resume` 是把 `tui` 当作用户自建 profile 的示例。

## 1. ACP

- 启动：`dsh --profile acp`，或 `dsh acp`（`acp` 是 profile 名，不是子命令）。`P dsh@rc.5 src/args.ts:13,92`。profile 模板是 `dsh-base` 加 `dsh-acp-app`。`P dsh-official-bundles lib/index.js:4-10`。
- 运行方式：stdout 只给 ACP，stdin 读到 EOF 就退出。`P dsh-acp-app lib/index.js:22-37`。这个 profile 关掉了自动起标题，默认模型 provider 是 `deepseek-official`。`P dsh-acp-app cordis.patch.yml:8-22`。
- 实现的方法：`initialize`、`authenticate`（什么都不做）、`session/new`、`session/list`、`session/resume`、`session/close`、`session/set_config_option`、`session/prompt`，通知 `session/cancel`。`P dsh-acp lib/index.js:1298`，`authenticate` 见 `:1137-1141`。
- 没有 `session/load`，也没有 `session/set_mode`。能力声明只有 `sessionCapabilities {close, list, resume}`，`authMethods` 为空。`:1133-1137`。
- `stopReason` 的映射（原文核对过，`:495-505`）：
  - `completed` → `end_turn`
  - `max-tokens` → `max_tokens`
  - `interrupted` → `cancelled`
  - `aborted`、`blocked`、`error` 也是 `end_turn`

  不会回 `refusal`、`max_turn_requests`。
- `session/prompt` 内部是 `agent.followup(...)`，消息来源记为 `user`。`:770-782`。同一会话已经有一轮在途时，报 `invalidParams`（原文 "a prompt is already in flight for this session"）。`:740`。
- 权限：
  - 会发 `session/request_permission`，选项只有 `allow-once`（`allow_once`）和 `reject-once`（`reject_once`）。回 `cancelled` 记为取消，选 `allow-once` 记为允许一次，其余一律记为拒绝。`:1093-1114`。
  - 要不要发、由什么决定：看 `dsh-base` 的沙箱策略和审批设置。默认是 `workspace-write` 加审批 `ask`；环境变量 `DSH_PERMISSION_MODE=danger-full-access` 时不再问。`P dsh-base cordis.patch.yml:243-275`。
  - 客户端一直不回答，请求就一直挂着。
- 会话存储和别的 profile 共用：ACP 用 `ctx.sessionPersistence`，根目录是 `$DSH_HOME/sessions`。`P dsh-acp lib/index.js:1048,1191,1240`，`P dsh-base cordis.patch.yml:138-141`。
- 会话标识：
  - `session/new` 的 `sessionId` 是一个 UUID，等会话写盘之后才回复。`:1146,1159`。
  - `session/resume` 要求 `cwd` 和会话记下的一致，不能是子 Agent 的会话。`:1184-1200`。
  - `session/list` 只回 `{sessionId, cwd}`，跳过正在用的会话。`:1020,1254`。

## 2. 插件唤醒会话

- `send(message, target, wakeup)`：
  - `followup`：下一轮，并唤醒；
  - `steer`：下一个 step，并唤醒；
  - `inject`：下一个 step，不唤醒。

  取消之后再唤醒的，降为下一轮。`P dsh-agent-loop lib/index.js:573-587`。接口注释见 `P dsh-agent lib/types/runtime-types.d.ts:214-237`。三者都返回 `void`。
- 确认：`ctx.sessions.flush(session)` 返回 `Promise<boolean>`，意思是「至少一个持久化的监听者参与了，而且都成功」。`P dsh-session lib/types/index.d.ts` 约 `:509`。
  - `dsh-schedule` 的用法：`followup` 之后 `flush`，得到 `false` 就报错。`P dsh-schedule lib/index.js:1366-1393`。
  - 没有按条消息的回执。
- `agent.whenIdle()`：整个 Agent 静下来时完成，不对应某一条消息。`runtime-types.d.ts:192`。

## 3. 插件能观察到的事件

- 一轮：会话事件 `turn/start`、`turn/end {turn, reason}`。结束原因有 `completed`、`aborted`、`blocked`、`error`、`max-tokens`、`interrupted`、`forked`。`P dsh-session lib/types/types.d.ts:170-216,268,279`。
- Agent 状态：`agent/status`（`idle` 或 `running`）、`agent/created`、`agent/disposed`、`agent/error` 等。`P dsh-agent runtime-types.d.ts:109-114,255-438`。
- 等批准：
  - 实时的是 `approval/request`（带工具名、调用 id、原因）。`P dsh-user-approval lib/types/types.d.ts:81`。
  - 记进会话的是 `approval/asked`、`approval/decided`，结果取值 `allowed-once`、`rejected`、`cancelled`、`unavailable`。`:37,48`。
- 会话：`session/created`、`session/disposed`。`P dsh-session index.d.ts:43,52`。
- 进程退出的事件：未找到。

## 4. 会话的标识与存储

- 默认目录 `~/.dsh`，可用环境变量 `DSH_HOME` 改，空白的值按没设处理。`P dsh-home-paths lib/index.js:11-15,101-111`。
- 存放位置：`$DSH_HOME/sessions/<由 cwd 得出的项目键>/<会话 id>/` 下的 `.jsonl` 文件。项目键把路径里的 `/` 换成 `-`。第一行是文件头（id、建立时刻、可选的 cwd 等）。`P dsh-session-persistence-jsonl lib/index.js:773-780,857-922`。
- 会话 id：ACP 建的是一个 UUID；`dsh headless` 建的是 `session-<uuid>`。`P dsh-headless lib/index.js:333`。
- 标题：有，插件用 `ctx.sessionTitle.get(session)`、`.rename(session, title)` 读写，改名会记一条事件。`P dsh-session-title lib/index.js:219,287,301`。ACP 的 `session/list` 不带标题。
- 列出会话：插件里用 `ctx.sessionPersistence.list()`、`.stat(id)`；命令行有没有列会话的命令，未找到。

## 5. 账号与配置

- `$DSH_HOME` 下有：
  - `profiles/<名字>/`、`sessions/`、`storages/`；
  - 所有 profile 共用的 `cordis.patch.yml`；
  - `.credentials.yaml`；
  - 匿名的使用统计 id `.anonymous-user-id`，环境变量 `DSH_TELEMETRY_DISABLED` 非空时不写。
- 凭据的查找顺序：`$DSH_HOME/.credentials.yaml`，进程环境变量，调用目录的 `.env`，`$DSH_HOME/.env`。`P dsh-credentials-local lib/index.js:13-21`。DeepSeek API key 的变量名默认是 `DEEPSEEK_API_KEY`。`P dsh-llm-deepseek-api-key lib/index.js:12,36`。
- 两个互不相干的「账号」：各用一个 `DSH_HOME` 就行，所有用户数据都在这一个根目录下（`dsh-home-paths:101-104`），未实测。
- 沙箱和审批模式取自进程环境的 `DSH_PERMISSION_MODE`。

## 6. 装插件

- `dsh plugin --profile <p> <pnpm 的参数…>` 转给那个 profile 目录里的 pnpm。`P dsh@rc.5 src/plugin.ts:65-108`。
- 第一次用时建 `$DSH_HOME/profiles/<p>/`，里面有 `package.json`、`cordis.patch.yml`、`pnpm-workspace.yaml`。`P dsh-app-boot lib/index.js:1373-1407`。失败时还原 `package.json` 和锁文件。`P dsh-plugin-manager lib/types/operations.js:337-357`。
- 能从本地路径装，会链接成 `link:/绝对路径`。卸载用 `remove`，同时拿掉它的依赖和配置层。`docs/user/develop/basic/publish.md:79-118`。
- 插件声明可用的 dsh 版本范围（`engines.dsh`），不合就拒装。`src/plugin.ts:18-63`。

## 7. 送进会话的消息的来源（`source.kind`）

- 类型是开放的：各模块各自声明自己的 `kind`。原文 "each producer declares its own `kind` in its own module; there is no shared catch-all `plugin` kind"，见 `P dsh-llm lib/types/message.d.ts:96-97`。
- 运行时只检查来源是对象、`kind` 是非空字符串。`P dsh-session lib/index.js:1249`。rc.1 那次读到的「写盘时异步校验，失败后每次写盘都失败」，在 rc.5 的这几个包里没找到对应代码，要实测确认。
- 给模型看时一律是 `user` 角色，正文原样送出，不加包装，来源不上线。`P dsh-llm lib/index.js:60-65`，`P dsh-llm-deepseek lib/index.js:1741-1753`。所以 4.6 的消息块怎么写，模型就看到什么。

## 8. headless

- 参数：`--json`、`--session-id <id>`（不存在的 id 报错）、`--permission-mode <预设>`、`--approval-policy ask|never`、`--add-dir <绝对路径>`（可重复）、任务文本（单独一个 `-` 表示从标准输入读）。`P dsh-headless lib/startup.js:37`。
- 续接已有会话的限制：
  - 会话要已经存在；
  - `cwd` 要和会话记下的一致；
  - 不能是子 Agent 的会话；
  - 不能带 agent preset；
  - 同一个进程里不能已经有一个在跑的 Agent。

  `lib/index.js:227-278`。
- 走 `followup`，等整个 Agent（包括子 Agent）静下来、写好盘，再退出：完成时退出码 `0`，否则 `1`。`:335-380`。

## 要实测的

- ACP 会话被 `headless --session-id` 和 web profile 续接时，历史是否完整。
- `turn/end` 的原因在各种失败情形下取什么值；ACP 回 `end_turn` 时怎样从会话事件里分出成败。
- 权限请求在 ACP 里挂着时，`agent/status` 报什么。
- `source.kind` 用自定义值时，写盘会不会失败（rc.1 记下的现象）。
- 以上都要 DeepSeek 的账号或 API key，会用掉模型用量。
