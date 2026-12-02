# 0002 实现的起点与工具链

> 实现类的决定：代码从哪里起步、用什么写、怎么检查。不改变规格里的任何行为。规格的章节号见 `spec/spec.md`。

## 结论

- **重写，不搬。** batolin 从空仓库开始写；agentline 里几块与规格无关的底层件按原样或小改搬过来，其余只作参考。
- **TypeScript，Node 24 起**，pnpm 工作区、biome、`node --test`。与 agentline 和 saveslot 是同一套。
- **本机的数据放 SQLite**（Node 自带的 `node:sqlite`），不再用 agentline 的追加日志。
- **本机这一侧没有运行时依赖。** 云端（第 3 步起）可以有。
- 合并请求的流水线跑 typecheck、lint、test；test 在 Node 24 和 26 上各跑一次。

## 为什么重写

agentline 的模型是「名字加收件人」：一个名字登记上来，别人按名字发给它，它用一个挂起的 `wait` 收。规格的模型是席位、实例、来源、主题与订阅、四档送达、状态机、启动器、用量上限。差别不在边上，在中间：

- 收件的去向从「名字」变成「主题」，一条消息可以投给零个、一个或多个订阅（4.3、4.4）。agentline 的队列、历史、名单都按名字组织。
- 送达从「有人在 `wait` 就交」变成按五项取最不打扰的方式（4.6）。agentline 只有一种：交给挂起的 `wait`，或推给常连的一方。
- 状态从 `listening` / `busy` / `offline` 三个推断值变成 4.7 的状态机，只用宿主给出的信息。agentline 的 `busy` 靠 hook 打的时间戳排先后，这一整套（`since`、`ORDER_MARGIN_MS`、早到的 `busy`、持有者文件、轮次文件）在规格下不再需要。
- Claude Code 适配器从「hook 挂起等待、退出码 2 唤醒」变成「收件 socket 为主、hook 只做 `passive` 和状态」（4.11）。agentline 的适配器整个建在前者上。
- 规则从 `mesh` / `star` 加名单变成按席位的四个主题列表、来源、上限（4.5）。

在 agentline 上改，等于把核心的四个文件（`broker/requests.ts`、`broker/delivery.ts`、`broker/state.ts`、`hook.ts`，约 1300 行）全部换掉，同时还要背着它的线上格式和 `AGENTLINE_*` 环境变量。不如从空仓库开始，把确实通用的几块搬过来。

## agentline 各部分的去向

| agentline | 去向 | 说明 |
|---|---|---|
| `protocol.ts` 的 `FrameDecoder`、`encodeFrame` | 搬 | 按行分帧、帧大小上限、溢出即断。与模型无关。 |
| `protocol.ts` 的 `Message`、错误码、名字格式 | 改 | 信封换成 4.6 的字段；名字与主题的格式按 4.3。`hello` 带协议版本的握手保留。 |
| `broker.ts` 的单实例锁（`link(2)` 建 pid 文件、接管互斥） | 搬 | 一个数据目录只有一个本机进程。连同 `broker-lock.test.ts` 一起搬。 |
| `client.ts`：连接、请求与回复配对、首次使用时自动拉起本机进程、拉起锁 | 搬，小改 | 拉起本机进程时按 4.11 清掉从别的会话继承来的环境变量。 |
| `broker/connections.ts` | 搬，小改 | 接受连接、分帧、把 `ProtocolError` 转成错误帧、推事件。 |
| `broker/requests.ts`、`broker/delivery.ts`、`broker/state.ts`、`broker/types.ts` | 弃，重写 | 见上一节。可以借用的局部：按序列化后的字节数切批（`takeBatch`）、未送达队列的条数与字节上限、被拒记录的限频。 |
| `journal.ts` | 弃 | 换成 SQLite，见下一节。保留它的两条做法：接受即落盘后才确认；两个故障注入点（写到一半、写完未确认）照样做进测试。 |
| `rules.ts` | 重写 | 新格式见 4.5。保留：按文件的 inode、大小、修改时间缓存，改了立即生效；规则文件坏了时拒绝，而不是放宽。 |
| `hook.ts`、`holders.ts`、`adapters/claude-code/` | 弃 | 新适配器按 4.11 写。保留的经验：hook 有硬时限、任何失败都不能影响会话、读 hook 输入要带超时。 |
| `format.ts` | 重写 | 4.6 的统一包装函数：固定格式的头几行、随机边界标记、`external` 正文的处理、长正文截断加取回命令。 |
| `render.ts` 的 `table` | 搬 | 事件的渲染按新的运行记录重写。 |
| `doctor.ts` | 重写 | 检查项按 4.13 和 4.11。 |
| `ulid.ts` | 搬 | 消息 `id`。 |
| `paths.ts` | 改 | 数据目录 `~/.batolin`，可用 `BATOLIN_HOME` 覆盖；目录 `0700`、socket `0600` 照旧。macOS 上 socket 路径不能超过约 104 字节，测试用短的临时目录。 |
| `dsh.ts`、`adapters/dsh/` | 暂留在 agentline | 第 6 步再看。 |
| `test/helpers.ts` 的 `Sandbox`（临时数据目录、驱动真实的命令行和本机进程） | 搬 | 测试的写法照旧：起真实的本机进程，不碰用户自己的数据目录。用例按规格重写。 |
| `scripts/cold-start.ts` | 搬 | 命令行冷启动耗时。hook 每一轮都要跑，这个数要盯。 |

agentline 本身在第 1 步做完之前继续用（README §2），之后冻结。

## 工具链

**语言与运行时：TypeScript，Node 24 起（`engines` 写 `>=24`），在 24 和 26 上测。**

考虑过 Go：单个二进制、启动快、能用 `getsockopt` 直接拿到 socket 对端的进程号和用户。没选它，因为：

- 团队现有的代码（agentline、saveslot、saveslot 云端）都是 TypeScript，写的人、审的人、工具链都现成。
- 本机协议是公开接口（§1「不做壳」），别的语言要接入照协议写就行，不需要 batolin 本身换语言。
- 拿不到对端进程号的后果有限，见下面「对端识别」。

**包管理：pnpm 工作区。** 版本写在根 `package.json` 的 `packageManager`。目录：

| 目录 | 内容 |
|---|---|
| `packages/local` | 本机进程、命令行 `batolin`、各宿主的适配器。没有运行时依赖。 |
| `packages/cloud` | 第 3 步起：控制面、中继、入口。 |

信封、本机协议、主题语法、规则格式先放在 `packages/local/src/protocol/` 下，不引用 `node:net`、`node:fs` 这类只属于本机进程的模块；第 3 步云端要用时再拆成单独的包。

**本机的存储：`node:sqlite`，WAL 模式，`synchronous=FULL`。** 规格要本机做的事里有好几样是按条件查：去重记录按（line，来源，主题，`dedup_key`）查、保留 14 天（4.6）；每个主题最近 200 条或 14 天的历史（4.12）；运行记录按时间段、席位、主题筛（4.13）；「交出去但没确认」的消息（4.6）；用量上限按时间回补的计数（4.10）；启动器记下自己启动过哪些实例（4.8）。agentline 的追加日志每次启动全量重放，靠压缩控制大小，做这些要自己写索引。SQLite 是 Node 自带的，不算依赖；只有本机进程打开数据库，命令行和 hook 都经 socket，所以 `node:sqlite` 在某些 Node 版本上的实验性提示不会出现在会话里。

第 1 步的第一件事是在 Node 24 和 26 上核实 `node:sqlite` 可用、落盘语义符合「接受即落盘」。不符合就退回 agentline 的追加日志，在这里补记。

**测试：`node --test`，直接跑 TypeScript 源码**（Node 自带的类型剥离），不经编译、不用测试框架。源码只用可剥离的语法（`tsconfig` 开 `erasableSyntaxOnly`）。发布时用 `tsc` 编出 `dist`，因为 Node 不剥离 `node_modules` 里的 TypeScript。

**检查：`tsc --noEmit`、biome（格式与 lint 一起）。** 编译选项和 biome 规则沿用 agentline 的严格设置（`strict`、`exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`、禁用非空断言和 `any`）。

**流水线：GitLab CI，只调用 `package.json` 里的脚本**，换平台或在本机跑都是同样的检查。合并请求上跑：`typecheck`、`lint`、`test`（Node 24、26 各一次）；`main` 上同样跑一遍。DCO 署名、密钥扫描以后再加。

## 对端识别

规格要本机进程认出连接来自哪个会话（4.2，沿进程关系），并且核对对端的操作系统用户。Node 没有取 unix socket 对端凭据的接口（`SO_PEERCRED`、`LOCAL_PEERCRED`、`getpeereid`），要拿得用原生扩展。第一版不用原生扩展，这样做（规格的措辞随后按此修改）：

- **对端的操作系统用户：靠数据目录的权限，启动时核对。** 别的用户（root 除外）在路径解析这一步就连不上，比连上之后再核还早一步；root 本来就在边界之外。不靠 socket 文件自己的权限，BSD 系上对它的处理历来不一致。本机进程启动时：
  - 用 `lstat` 检查数据目录，不能是符号链接；
  - 属主是当前有效用户，权限里没有任何 group、other 位；
  - 不符就拒绝启动，并说明原因；
  - socket 只建在这个目录里，不放在共享的 `/tmp` 根下。

  `batolin doctor` 做同样的检查。平台给得出对端凭据时再核对一次，属于可选。
- **调用者是哪个会话：命令行自报进程号。** 命令行在请求里带上自己的进程号；本机进程核对这个进程活着、属于本用户，再沿父进程往上对已认领的实例。对不上、或者没带进程号的，算操作者。自报的进程号可以伪造，这在同一个操作系统用户之下本来就是护栏（8.1、4.13），与读环境变量偷实例凭据同一级。请求里的这个字段是**可选的提示**：平台给得出对端进程号时以内核给的为准、忽略自报的，格式不用变。

## 不在这里定的

- 命令行的短名（第一版范围 §7）。
- 接入约定里的环境变量名、socket 的位置、本机协议的请求名与字段：它们是公开接口，由规格定。
